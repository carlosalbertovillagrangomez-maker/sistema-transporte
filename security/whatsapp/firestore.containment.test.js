import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, updateDoc, where } from 'firebase/firestore';
import { parseWebhook, signatureValid } from '../../server/whatsapp/core.js';
import { handleRouteEvent, processWebhook } from '../../server/whatsapp/service.js';
import { createStore } from '../../server/whatsapp/store.js';

const projectId = 'demo-triplogix-whatsapp-containment';
const origin = 'http://127.0.0.1:8088';
const reserved = [
  'whatsappEnviosV2',
  'whatsappBajasV2',
  'whatsappAutomationRunsV2',
  'whatsappAutorizacionesV2',
  'whatsappControlesV2',
  '_triplogix_whatsapp_connectivity',
];
const companyId = 'company000001';
const routeId = 'route00000001';
const recordId = '9'.repeat(64);
const messageId = 'wamid.fixture';
let env;

before(async () => {
  if (process.env.FIRESTORE_EMULATOR_HOST !== '127.0.0.1:8088') {
    throw new Error('Run this test against the local Firestore emulator.');
  }
  const rules = await readFile(new URL('./firestore.containment.rules', import.meta.url), 'utf8');
  env = await initializeTestEnvironment({ projectId, firestore: { rules, host: '127.0.0.1', port: 8088 } });
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    const fixtures = [
      ['administradores/admin-fixture', { email: 'dispatch@example.invalid' }],
      [`rutas/${routeId}`, { clientId: companyId, client: 'Empresa ficticia', driverId: 'driver-fixture', status: 'Pendiente' }],
      [`clientes/${companyId}`, { type: 'Empresa', name: 'Empresa ficticia' }],
      ['conductores/driver-fixture', { phone: '0000000001' }],
      ['recuperacionesCuenta/recovery-fixture', { requestedAt: '2026-12-17' }],
      ...reserved.flatMap((name) => [[`${name}/fixture`, { fixture: true }], [`${name}/fixture/sub/child`, { fixture: true }]]),
    ];
    await Promise.all(fixtures.map(([path, value]) => setDoc(doc(db, path), value)));
  });
});

after(async () => env?.cleanup());

test('browser and app accounts cannot read, create, update or delete server records', async () => {
  const clients = [
    env.unauthenticatedContext(),
    env.authenticatedContext('dispatcher-fixture', {
      email_verified: true, triplogixRole: 'dispatcher', triplogixCompanyIds: [companyId],
    }),
  ];
  for (const client of clients) {
    const db = client.firestore();
    for (const name of reserved) {
      const fixture = doc(db, name, 'fixture');
      await assertFails(getDocs(collection(db, name)));
      await assertFails(getDoc(fixture));
      await assertFails(setDoc(doc(db, name, 'new'), { fixture: true }));
      await assertFails(updateDoc(fixture, { fixture: false }));
      await assertFails(deleteDoc(fixture));
      await assertFails(getDoc(doc(db, name, 'fixture', 'sub', 'child')));
    }
  }
});

test('existing dispatcher and mobile queries and route writes still work in the emulator', async () => {
  const db = env.unauthenticatedContext().firestore();
  for (const [name, field, value] of [
    ['administradores', 'email', 'dispatch@example.invalid'],
    ['rutas', 'driverId', 'driver-fixture'],
    ['conductores', 'phone', '0000000001'],
  ]) {
    const result = await assertSucceeds(getDocs(query(collection(db, name), where(field, '==', value))));
    assert.equal(result.size, 1);
  }
  await assertSucceeds(getDocs(collection(db, 'rutas')));
  await assertSucceeds(getDocs(collection(db, 'clientes')));
  await assertSucceeds(getDocs(collection(db, 'recuperacionesCuenta')));
  const route = doc(db, 'rutas', 'temporary-fixture');
  await assertSucceeds(setDoc(route, { clientId: companyId }));
  await assertSucceeds(updateDoc(route, { status: 'Programada' }));
  await assertSucceeds(deleteDoc(route));
});

test('a signed delivery event persists through the server store and the dispatcher reads its status', async () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const credentials = JSON.stringify({
    project_id: 'sistema-transporte-dec9d',
    client_email: 'emulator@example.invalid',
    private_key: privateKey.export({ format: 'pem', type: 'pkcs8' }),
  });
  const store = await createStore({ credentials }, async (url, options) => {
    if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'owner' });
    const destination = new URL(url);
    assert.equal(destination.origin, 'https://firestore.googleapis.com');
    const path = destination.pathname.replace('/projects/sistema-transporte-dec9d/', `/projects/${projectId}/`);
    assert.notEqual(path, destination.pathname);
    const emulatorOptions = path.endsWith('/documents:commit')
      ? { ...options, body: options.body.replaceAll('projects/sistema-transporte-dec9d/', `projects/${projectId}/`) }
      : options;
    return fetch(origin + path + destination.search, emulatorOptions);
  });
  const at = '2026-12-17T18:00:00.000Z';
  assert.equal(await store.create('whatsappEnviosV2', recordId, {
    routeId, companyId, event: 'servicio_programado', status: 'accepted', wamid: messageId, createdAt: at,
  }), true);
  const beforeDelivery = await store.get('whatsappEnviosV2', recordId);
  const body = {
    object: 'whatsapp_business_account',
    entry: [{ id: 'fixture-waba', changes: [{ field: 'messages', value: {
      metadata: { phone_number_id: 'fixture-phone' },
      statuses: [{ id: messageId, status: 'delivered', timestamp: String(Date.parse(at) / 1000) }],
    } }] }],
  };
  const bytes = Buffer.from(JSON.stringify(body));
  const appSecret = 'fixture-signing-secret';
  const signature = 'sha256=' + createHmac('sha256', appSecret).update(bytes).digest('hex');
  assert.equal(signatureValid(bytes, signature, appSecret), true);
  const events = parseWebhook(JSON.parse(bytes), 'fixture-waba', 'fixture-phone');
  assert.equal(events.length, 1);
  await processWebhook(store, events);
  assert.equal(await store.cas('whatsappEnviosV2', beforeDelivery, { ...beforeDelivery, status: 'sent' }), false);
  const claims = { sub: 'dispatcher-fixture', triplogixRole: 'dispatcher', triplogixCompanyIds: [companyId] };
  const request = { routeId, event: 'servicio_programado', action: 'inspect' };
  const result = await handleRouteEvent(store, { live: false }, claims, request, { now: Date.parse(at) });
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0].status, 'delivered');
  assert.equal(result.records[0].deliveredAt, at);
  await assert.rejects(handleRouteEvent(store, { live: false }, { ...claims, triplogixCompanyIds: ['other-company'] }, request), { status: 403 });
});
