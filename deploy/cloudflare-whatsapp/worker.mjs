const WABA = '1323577319923956';
const PHONE = '1479658761903037';
// Base64 plus the envelope must fit in Cloudflare's 128 KB queue message limit.
const MAX_BODY = 90000;
const encoder = new TextEncoder();

function reply(body, status = 200) {
  return new Response(body, { status, headers: {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  } });
}

function configured(env) {
  return typeof env.META_APP_SECRET === 'string' && env.META_APP_SECRET.length >= 16
    && typeof env.WEBHOOK_VERIFY_TOKEN === 'string' && env.WEBHOOK_VERIFY_TOKEN.length >= 16
    && typeof env.EVENTS?.send === 'function';
}

function sameToken(a, b) {
  const x = encoder.encode(a), y = encoder.encode(b);
  if (x.length !== y.length) return false;
  let difference = 0;
  for (let i = 0; i < x.length; i++) difference |= x[i] ^ y[i];
  return difference === 0;
}

async function boundedBody(request) {
  if (Number(request.headers.get('Content-Length')) > MAX_BODY || !request.body) return null;
  const reader = request.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BODY) { await reader.cancel(); return null; }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const result = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength; }
  return result;
}

async function authentic(bytes, signature, secret) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const hash = Uint8Array.from(signature.slice(7).match(/../g), part => parseInt(part, 16));
  return crypto.subtle.verify('HMAC', key, hash, bytes);
}

function encodeBody(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

function scope(payload) {
  if (payload?.object !== 'whatsapp_business_account' || !Array.isArray(payload.entry)) return 'ignore';
  let target = false, other = false;
  for (const entry of payload.entry) {
    if (entry?.id !== WABA || !Array.isArray(entry.changes)) { other = true; continue; }
    for (const change of entry.changes) {
      if (change?.field === 'messages' && change.value?.metadata?.phone_number_id === PHONE) target = true;
      else other = true;
    }
  }
  return target ? (other ? 'mixed' : 'target') : 'ignore';
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/webhook') return reply('Not found', 404);
    if (!configured(env)) return reply('Unavailable', 503);
    if (request.method === 'GET') {
      const query = url.searchParams;
      const token = query.get('hub.verify_token') || '';
      const challenge = query.get('hub.challenge') || '';
      if (query.get('hub.mode') !== 'subscribe' || !/^\d{1,64}$/.test(challenge)
          || !sameToken(token, env.WEBHOOK_VERIFY_TOKEN)) return reply('Forbidden', 403);
      return reply(challenge);
    }
    if (request.method !== 'POST') return reply('Method not allowed', 405);
    const signature = request.headers.get('X-Hub-Signature-256') || '';
    if (!/^sha256=[a-f0-9]{64}$/i.test(signature)) return reply('Forbidden', 403);
    try {
      const bytes = await boundedBody(request);
      if (!bytes) return reply('Payload too large', 413);
      if (!await authentic(bytes, signature, env.META_APP_SECRET)) return reply('Forbidden', 403);
      let payload;
      try { payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
      catch { return reply('Invalid JSON', 400); }
      const destination = scope(payload);
      if (destination === 'ignore') return reply('OK');
      if (destination === 'mixed') return reply('Unexpected mixed scope', 503);
      const envelope = JSON.stringify({ version: 1, bodyBase64: encodeBody(bytes), signature: signature.toLowerCase() });
      // Only acknowledge Meta after the original signed bytes have been persisted.
      await env.EVENTS.send(envelope, { contentType: 'text' });
      return reply('OK');
    } catch { return reply('Temporary failure', 503); }
  },
};
