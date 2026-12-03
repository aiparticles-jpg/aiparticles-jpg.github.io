const USER_ID_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const INVITATION_KEY_RE = /^[A-Za-z0-9_-]{43}$/;

export function getContactMigrationCandidate(contact) {
  const oldId = String(contact?.user_id || "");
  const storedSupabaseId = String(contact?.supabase_user_id || "");
  const newId = USER_ID_UUID_RE.test(oldId) ? oldId.toLowerCase() :
    (USER_ID_UUID_RE.test(storedSupabaseId) ? storedSupabaseId.toLowerCase() : null);
  if (!newId) return { eligible: false, reason: "missing_supabase_auth_uuid" };

  const currentKey = typeof contact?.invitation_secret === "string" ?
    contact.invitation_secret : contact?.invitation_id;
  if (typeof currentKey !== "string" || !INVITATION_KEY_RE.test(currentKey)) {
    return { eligible: false, reason: "missing_256_bit_key" };
  }
  return { eligible: true, oldId, newId, currentKey };
}

export function partitionContactsForSupabaseMigration(contacts) {
  const migratable = [];
  const unresolved = [];
  for (const contact of contacts) {
    const candidate = getContactMigrationCandidate(contact);
    if (candidate.eligible) migratable.push({ contact, ...candidate });
    else unresolved.push({ contact, reason: candidate.reason });
  }
  return { migratable, unresolved };
}

export function isSupabaseContactActive(contact) {
  return !!contact &&
    (typeof contact.user_id === "string" && USER_ID_UUID_RE.test(contact.user_id)) &&
    typeof contact.invitation_id === "string" && INVITATION_KEY_RE.test(contact.invitation_id);
}
