import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import worker from './worker.mjs';

const url = 'https://example.invalid/webhook';
const secret = 'synthetic-meta-secret-for-tests';
const verify = 'synthetic-verify-token-for-tests';
const fixture = () => ({ object: 'whatsapp_business_account', entry: [{
  id: '1323577319923956', changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: '1479658761903037' },
    messages: [{ type: 'text', text: { body: 'Consentimiento ficticio · México' } }],
  } }],
}] });
function environment(send) { return { META_APP_SECRET: secret, WEBHOOK_VERIFY_TOKEN: verify, EVENTS: { send } }; }
function sign(body) { return 'sha256=' + createHmac('sha256', secret).update(body).digest('hex'); }
function post(body, signature = sign(body)) { return new Request(url, { method: 'POST', body, headers: { 'X-Hub-Signature-256': signature } }); }

test('correct challenge and rejection of wrong or malformed challenge', async () => {
  const env = environment(() => assert.fail('GET must not enqueue'));
  const params = new URLSearchParams({ 'hub.mode': 'subscribe', 'hub.verify_token': verify, 'hub.challenge': '12345' });
  let result = await worker.fetch(new Request(url + '?' + params), env);
  assert.equal(result.status, 200); assert.equal(await result.text(), '12345');
  params.set('hub.challenge', 'abc');
  assert.equal((await worker.fetch(new Request(url + '?' + params), env)).status, 403);
  params.set('hub.challenge', '12345'); params.set('hub.verify_token', 'incorrect-token');
  assert.equal((await worker.fetch(new Request(url + '?' + params), env)).status, 403);
});

test('queue persists exact raw bytes and original signature before success', async () => {
  let envelope;
  const env = environment(async (message, options) => {
    assert.deepEqual(options, { contentType: 'text' }); envelope = JSON.parse(message);
  });
  const body = JSON.stringify(fixture(), null, 2) + '\n';
  const response = await worker.fetch(post(body), env);
  assert.equal(response.status, 200);
  assert.equal(Buffer.from(envelope.bodyBase64, 'base64').toString('utf8'), body);
  assert.equal(envelope.signature, sign(body)); assert.equal(envelope.version, 1);
});

test('invalid signatures, foreign assets, malformed payload and oversized events do not enter queue', async () => {
  const env = environment(() => assert.fail('unexpected queued event'));
  const valid = fixture();
  assert.equal((await worker.fetch(post(JSON.stringify(valid), ''), env)).status, 403);
  assert.equal((await worker.fetch(post(JSON.stringify(valid) + ' ', sign(JSON.stringify(valid))), env)).status, 403);
  const foreign = fixture(); foreign.entry[0].changes[0].value.metadata.phone_number_id = '123';
  assert.equal((await worker.fetch(post(JSON.stringify(foreign)), env)).status, 200);
  valid.entry.push(foreign.entry[0]);
  assert.equal((await worker.fetch(post(JSON.stringify(valid)), env)).status, 503);
  assert.equal((await worker.fetch(post('not-json'), env)).status, 400);
  assert.equal((await worker.fetch(post('x'.repeat(90001)), env)).status, 413);
  assert.equal((await worker.fetch(post('{}'), {})).status, 503);
});

test('storage failure returns non-success for Meta retry', async () => {
  const env = environment(async () => { throw new Error('synthetic queue outage'); });
  assert.equal((await worker.fetch(post(JSON.stringify(fixture())), env)).status, 503);
});
