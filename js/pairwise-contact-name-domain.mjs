export function normalizePairwiseContactName(value) {
  return String(value ?? "").normalize("NFC").trim().toLocaleLowerCase("ru-RU");
}
export function resolvePairwiseContactNameState({ invitation, contacts, name, targetSurrogate = null }) {
  if (!invitation || typeof invitation.invitation_id !== "string" || !Array.isArray(contacts)) {
    throw new TypeError("Invitation and contacts are required.");
  }
  const existingContact = contacts.find(contact =>
    (typeof targetSurrogate === "string" && contact?.contact_surrogate === targetSurrogate) ||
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
  const currentName = existingContact?.display_name || requestedName;
  return keepExistingName || normalizePairwiseContactName(requestedName) === normalizePairwiseContactName(currentName)
    ? currentName : String(requestedName ?? "").trim();
}
