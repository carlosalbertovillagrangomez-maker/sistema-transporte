import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { APPROVALS, approvalFingerprint } from '../server/whatsapp/authorization.js';
import { EVENTS, buildEvents, phone } from '../server/whatsapp/core.js';
import { routeIdValid } from '../server/whatsapp/service.js';

// Read only independently verified route and consent evidence supplied by an administrator.
export function prepareWhatsAppApproval(input, now = Date.now()) {
  const { route, company, driver, event, recipient, expiresAt, consentAt,
    consentReference, approvedBy, legacyChecked, independentlyVerified, confirmArrival } = input ?? {};
  const consent = Date.parse(consentAt);
  const expiry = Date.parse(expiresAt);
  const number = phone(recipient);
  if (!routeIdValid(route?.id) || !routeIdValid(company?.id) || route.clientId !== company.id ||
      company.type !== 'Empresa' || !company.name || route.client !== company.name ||
      !Object.hasOwn(EVENTS, event || '') || !number || independentlyVerified !== true || legacyChecked !== true ||
      !Number.isFinite(consent) || consent > now || !Number.isFinite(expiry) || expiry <= now || expiry > now + 86400000 ||
      typeof consentReference !== 'string' || !consentReference.trim() || consentReference.length > 120 ||
      typeof approvedBy !== 'string' || !approvedBy.trim() || approvedBy.length > 120) {
    throw new Error('Faltan datos verificados o la vigencia es inválida.');
  }
  const candidates = buildEvents({ event, route, company, driver, now, confirmArrival: confirmArrival === true, requiresProtectedConsent: true })
    .filter(message => message.phone === number);
  if (candidates.length !== 1) throw new Error('El destinatario no tiene un aviso elegible único.');
  const [message] = candidates;
  return {
    collection: APPROVALS, documentId: message.id,
    data: {
      status: 'approved', companyId: company.id, fingerprint: approvalFingerprint(message, company.id),
      approvedBy: approvedBy.trim(), approvedAt: new Date(now).toISOString(),
      consentReference: consentReference.trim(), consentAt: new Date(consent).toISOString(),
      expiresAt: new Date(expiry).toISOString(), legacyChecked: true,
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) throw new Error();
    const input = JSON.parse(await readFile(process.argv[2], 'utf8'));
    console.log(JSON.stringify(prepareWhatsAppApproval(input), null, 2));
  } catch {
    console.error('No se generó la autorización. Revisa el archivo de evidencia y la vigencia del aviso.');
    process.exitCode = 1;
  }
}
