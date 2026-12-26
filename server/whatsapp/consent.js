import { SETTINGS } from './authorization.js';
import { hash, phone } from './core.js';
import { consentRoles, validConsentCode } from './consent-protocol.js';

const subject = (role, digest) => `consent_v1_${role}_${digest}`;
const receipt = code => `consent_receipt_${hash(code)}`;
const validDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const validTime = value => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

export async function saveConsent(store, event, now = Date.now()) {
  const number = phone(event.phone);
  if (!number || !consentRoles.has(event.role) || !validConsentCode(event.code) ||
      typeof event.active !== 'boolean' || !validTime(event.at) || event.at > now + 120000 ||
      typeof event.messageId !== 'string' || !/^wamid\.[A-Za-z0-9_+\/=-]{1,512}$/.test(event.messageId)) return;

  const phoneHash = hash(number);
  const receiptId = receipt(event.code);
  const value = { role: event.role, phoneHash, active: event.active, at: event.at, eventId: hash(event.messageId), version: 1 };
  if (!await store.create(SETTINGS, receiptId, value)) {
    // Only a retry of the same Meta event may complete a partially recorded confirmation.
    const previous = await store.get(SETTINGS, receiptId);
    if (previous?.eventId !== value.eventId || previous.phoneHash !== phoneHash || previous.role !== value.role) return;
  }

  const key = subject(event.role, phoneHash);
  for (let attempt = 0; attempt < 5; attempt++) {
    const previous = await store.get(SETTINGS, key);
    if (!previous) {
      if (await store.create(SETTINGS, key, value)) return;
      continue;
    }
    // Preserve a withdrawal when events arrive in the same second or out of order.
    if (previous.at > value.at || (previous.at === value.at && (!previous.active || value.active))) return;
    if (await store.cas(SETTINGS, previous, value)) return;
  }
  throw new Error('Consent state unavailable.');
}

export async function hasRecipientConsent(store, message) {
  const number = phone(message.phone);
  if (!number || !consentRoles.has(message.role)) return false;
  const current = await store.get(SETTINGS, subject(message.role, hash(number)));
  return current?.version === 1 && current.active === true;
}

export async function readConsent(store, { role, code, phoneHash } = {}) {
  if (!consentRoles.has(role) || !validConsentCode(code) || !validDigest(phoneHash)) return null;
  const entry = await store.get(SETTINGS, receipt(code));
  if (entry?.phoneHash !== phoneHash || entry.role !== role) return { state: 'pending' };
  const current = await store.get(SETTINGS, subject(role, phoneHash));
  if (!current || current.at < entry.at) return { state: 'pending' };
  const optedOut = await store.get('whatsappBajasV2', phoneHash);
  return { state: current.active && !optedOut ? 'active' : 'inactive' };
}

export async function withdrawConsent(store, {role,code,phoneHash}, now=Date.now()) {
  if (!consentRoles.has(role) || !validConsentCode(code) || !validDigest(phoneHash)) return null;
  const effective = await store.get(SETTINGS, receipt(code));
  if (effective?.phoneHash !== phoneHash || effective.role !== role) return null;
  const key = subject(role,phoneHash);
  for (let attempt=0;attempt<5;attempt++) {
    const current=await store.get(SETTINGS,key);
    if (!current || current.at < effective.at) return null;
    if (current.active === false) return {state:'inactive'};
    if (current.eventId !== effective.eventId) return {state:'confirmation_required'};
    const value={...current,active:false,at:Math.max(now,current.at),source:'settings'};
    if (await store.cas(SETTINGS,current,value)) return {state:'inactive'};
  }
  throw new Error('Consent state unavailable.');
}
