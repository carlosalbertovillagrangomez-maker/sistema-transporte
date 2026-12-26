import assert from 'node:assert/strict';
import test from 'node:test';
import { checkWhatsAppMeta } from '../scripts/check-whatsapp-meta.mjs';

const env = {
  VERCEL_ENV: 'production', WHATSAPP_ACCESS_TOKEN: 'fixture-only',
  WHATSAPP_GRAPH_API_VERSION: 'v27.0', WHATSAPP_BUSINESS_ACCOUNT_ID: '1323577319923956',
};

test('Meta subscription check only uses the configured production account and never follows a redirect', async () => {
  assert.deepEqual(await checkWhatsAppMeta({ ...env, VERCEL_ENV: 'preview' }, () => assert.fail()), { status: 'skipped' });
  assert.deepEqual(await checkWhatsAppMeta({ ...env, WHATSAPP_BUSINESS_ACCOUNT_ID: 'other' }, () => assert.fail()), { status: 'configuration_required' });
  const result = await checkWhatsAppMeta(env, async (url, options) => {
    assert.equal(url, 'https://graph.facebook.com/v27.0/1323577319923956/subscribed_apps?limit=100');
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer fixture-only');
    return Response.json({ data: [{ whatsapp_business_api_data: { id: '1476496503937682' } }] });
  });
  assert.deepEqual(result, { status: 'subscribed' });
});

test('Meta errors and incomplete results do not expose response data or confirm the subscription', async () => {
  assert.deepEqual(await checkWhatsAppMeta(env, async () => Response.json({ error: 'fixture-only' }, { status: 403 })), { status: 'unavailable', http: 403 });
  assert.deepEqual(await checkWhatsAppMeta(env, async () => Response.json({ data: [] })), { status: 'not_subscribed' });
  assert.deepEqual(await checkWhatsAppMeta(env, async () => Response.json({ data: [], paging: { next: 'fixture-only' } })), { status: 'inconclusive' });
});
