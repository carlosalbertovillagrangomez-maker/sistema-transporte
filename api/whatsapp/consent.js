import { createStore, config, firebaseConfigured } from '../../server/whatsapp/store.js';
import { readConsent, withdrawConsent } from '../../server/whatsapp/consent.js';
import { consentRoles, validConsentCode } from '../../server/whatsapp/consent-protocol.js';

const headers = {
  'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type', 'Cache-Control': 'no-store',
};

export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    if (request.method !== 'POST') return new Response(null, { status: 405, headers });
    const c = config();
    if (!c.consentCapture || !firebaseConfigured(c)) return Response.json({ state: 'unavailable' }, { status: 503, headers });
    if (Number(request.headers.get('Content-Length') || 0) > 1024) return new Response(null, { status: 413, headers });
    let body;
    try {
      const text = await request.text();
      if (text.length > 1024) return new Response(null, { status: 413, headers });
      body = JSON.parse(text);
    } catch { return new Response(null, { status: 400, headers }); }
    if (!['status','withdraw'].includes(body?.action)||!consentRoles.has(body?.role) || !validConsentCode(body?.code) ||
        typeof body.phoneHash!=='string'||!/^[a-f0-9]{64}$/.test(body.phoneHash)) {
      return new Response(null, { status: 400, headers });
    }
    try {
      const store=await createStore(c);
      const result=await (body.action==='withdraw'?withdrawConsent(store,body):readConsent(store,body));
      return result?Response.json(result,{headers}):new Response(null,{status:403,headers});
    } catch { return Response.json({ state: 'unavailable' }, { status: 503, headers }); }
  },
};
