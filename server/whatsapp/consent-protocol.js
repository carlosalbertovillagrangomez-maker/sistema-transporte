export const consentRoles = new Set(['passenger', 'driver']);
export const validConsentCode = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);

const accept = /^Acepto recibir avisos operativos de TRIPLOGIX por WhatsApp como (pasajero|conductor)\. Código: ([a-f0-9]{32})$/i;
const revoke = /^Retiro mi autorización para avisos de TRIPLOGIX por WhatsApp como (pasajero|conductor)\. Código: ([a-f0-9]{32})$/i;

export function parseConsentText(text) {
  if (typeof text !== 'string' || text.length > 180) return null;
  const normalized = text.normalize('NFC').trim();
  const grant = accept.exec(normalized);
  const parsed = grant || revoke.exec(normalized);
  if (!parsed) return null;
  return { active: Boolean(grant), role: parsed[1].toLowerCase() === 'conductor' ? 'driver' : 'passenger', code: parsed[2].toLowerCase() };
}
