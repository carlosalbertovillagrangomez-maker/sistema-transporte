import { hash, messageBody } from './core.js';

export const APPROVALS = 'whatsappAutorizacionesV2';
export const SETTINGS = 'whatsappControlesV2';

// Bind the approval to the company, route, recipient and exact body sent to Meta.
export const approvalFingerprint = (message, companyId) => hash(JSON.stringify([
  companyId, message.routeId, message.event, message.role, messageBody(message),
]));

export async function hasApproval(store, message, companyId, now = Date.now()) {
  const approval = await store.get(APPROVALS, message.id);
  if (approval?.status !== 'approved' || approval.companyId !== companyId ||
      approval.fingerprint !== approvalFingerprint(message, companyId)) return false;

  const approvedAt = Date.parse(approval.approvedAt);
  const consentAt = Date.parse(approval.consentAt);
  const expiresAt = Date.parse(approval.expiresAt);
  return approval.legacyChecked === true &&
    typeof approval.consentReference === 'string' && approval.consentReference.trim().length > 0 &&
    typeof approval.approvedBy === 'string' && approval.approvedBy.trim().length > 0 &&
    Number.isFinite(consentAt) && consentAt <= approvedAt && approvedAt <= now &&
    now < expiresAt && expiresAt - approvedAt <= 86400000;
}
