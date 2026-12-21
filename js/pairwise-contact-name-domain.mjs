export function normalizePairwiseContactName(value) {
  return String(value ?? "").normalize("NFC").trim().toLocaleLowerCase("ru-RU");
}
export async function resolvePairwiseContactNameState({ invitation, contacts, name, deriveInvitationKeyHash }) {
  if (!invitation || typeof invitation.invitation_id !== "string" || !Array.isArray(contacts) || typeof deriveInvitationKeyHash !== "function") throw new TypeError("Invitation, contacts and identity derivation are required.");
  let existingContact = null;
  for (const contact of contacts) {
    if (typeof contact?.contact_surrogate !== "string" || typeof contact.local_is_canonical_a !== "boolean") continue;
    const expectedHash = await deriveInvitationKeyHash(invitation.invitation_id);
    if (expectedHash === contact.invitation_key_hash) { existingContact = contact; break; }
  }
  const normalizedName = normalizePairwiseContactName(name);
  const nameConflict = !existingContact && !!normalizedName && contacts.some(contact => normalizePairwiseContactName(contact?.display_name || "") === normalizedName);
  return { existingContact, nameConflict };
}
export function hasPairwiseContactNameConflict(contacts, name, excludedSurrogate = null) {
  const normalized = normalizePairwiseContactName(name);
  return !!normalized && contacts.some(contact => contact?.contact_surrogate !== excludedSurrogate && normalizePairwiseContactName(contact?.display_name || "") === normalized);
}
export function choosePairwiseContactDisplayName({ requestedName, existingContact, keepExistingName = false }) {
  const currentName = existingContact?.display_name || requestedName;
  return keepExistingName || normalizePairwiseContactName(requestedName) === normalizePairwiseContactName(currentName) ? currentName : String(requestedName ?? "").trim();
}
