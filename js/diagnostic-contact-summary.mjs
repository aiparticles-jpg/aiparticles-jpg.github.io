export function findDiagnosticContact(contacts, query = "") {
  const list = Array.isArray(contacts) ? contacts : [];
  const normalized = String(query || "").trim().toLocaleLowerCase("ru");
  if (!normalized) return list[0] || null;
  return list.find(contact =>
    String(contact?.display_name || "").toLocaleLowerCase("ru").includes(normalized)
  ) || null;
}

export function summarizeDiagnosticInvitations(contacts, createdInvitations) {
  const list = Array.isArray(contacts) ? contacts : [];
  const invitations = Array.isArray(createdInvitations) ? createdInvitations : [];
  const redeemedHashes = new Set(
    list.flatMap(contact => Array.isArray(contact?.invitation_hashes) ? contact.invitation_hashes : [])
  );
  const redeemed = invitations.filter(invitation =>
    typeof invitation?.invitation_hash === "string" && redeemedHashes.has(invitation.invitation_hash)
  );
  return Object.freeze({
    created: invitations.length,
    redeemed: redeemed.length,
    redeemedInvitationIds: Object.freeze(redeemed.map(invitation => invitation.invitation_id))
  });
}

export function countDiagnosticContactRedemptions(contact, createdInvitations) {
  const linked = new Set(Array.isArray(contact?.invitation_hashes) ? contact.invitation_hashes : []);
  return (Array.isArray(createdInvitations) ? createdInvitations : []).filter(invitation =>
    typeof invitation?.invitation_hash === "string" && linked.has(invitation.invitation_hash)
  ).length;
}
