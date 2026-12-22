const USER_ID_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const INVITATION_KEY_RE = /^[A-Za-z0-9_-]{43}$/;

export function isSupabaseContactActive(contact) {
  return !!contact &&
    typeof contact.user_id === "string" && USER_ID_UUID_RE.test(contact.user_id) &&
    typeof contact.invitation_id === "string" && INVITATION_KEY_RE.test(contact.invitation_id);
}
