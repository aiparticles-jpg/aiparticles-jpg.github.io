export function normalizePairwiseContactName(value) {
  return String(value ?? "").normalize("NFC").trim().toLocaleLowerCase("ru-RU");
}
export function resolvePairwiseContactNameState({ invitation, invitationHash = null, contacts, name, targetSurrogate = null }) {
  if (!invitation || typeof invitation.invitation_id !== "string" || !Array.isArray(contacts)) {
    throw new TypeError("Invitation and contacts are required.");
  }
  const existingContact = contacts.find(contact =>
    (typeof targetSurrogate === "string" && contact?.contact_surrogate === targetSurrogate) ||
    (typeof invitationHash === "string" && contact?.invitation_hash === invitationHash) ||
    contact?.shared_secret === invitation.invitation_id
  ) || null;
  const normalizedName = normalizePairwiseContactName(name);
  const nameConflict = !existingContact && !!normalizedName && contacts.some(contact =>
    normalizePairwiseContactName(contact?.display_name || "") === normalizedName
  );
  return { existingContact, nameConflict };
}
export function hasPairwiseContactNameConflict(contacts, name, excludedSurrogate = null) {
  const normalized = normalizePairwiseContactName(name);
  return !!normalized && contacts.some(contact => contact?.contact_surrogate !== excludedSurrogate &&
    normalizePairwiseContactName(contact?.display_name || "") === normalized);
}
export function choosePairwiseContactDisplayName({ requestedName, existingContact, keepExistingName = false }) {
  const requested = String(requestedName ?? "").trim();
  const currentName = existingContact?.display_name || requested;
  if (!requested && existingContact?.display_name) return existingContact.display_name;
  return keepExistingName || normalizePairwiseContactName(requested) === normalizePairwiseContactName(currentName)
    ? currentName : requested;
}
