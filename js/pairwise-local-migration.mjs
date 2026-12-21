import { listContacts, migrateLegacyDataToPairwise } from "./local-store.js?v=55";
import { mapLegacyPairwiseContacts } from "./pairwise-identity-client.mjs?v=2";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Explicitly migrate the current browser's legacy local records after the
 * authenticated server has confirmed which old UUID contacts are still linked.
 * This does not delete or rewrite any UUID-keyed legacy store.
 */
export async function migrateCurrentDeviceLegacyDataToPairwise(supabase, localUserId) {
  if (typeof localUserId !== "string" || !UUID_RE.test(localUserId)) {
    throw new TypeError("A valid current Supabase Auth UUID is required.");
  }
  const legacyContacts = await listContacts();
  const legacyPeerIds = legacyContacts
    .map(contact => String(contact?.user_id || "").toLowerCase())
    .filter(userId => UUID_RE.test(userId) && userId !== localUserId.toLowerCase());

  if (legacyPeerIds.length > 500) {
    throw new RangeError("More than 500 legacy contacts require migration; run bounded batches.");
  }
  if (!legacyPeerIds.length) {
    return {
      linked_contacts: 0,
      unresolved_contacts: 0,
      conversations: 0,
      call_history: 0,
      outbox_requiring_reencrypt: 0,
      quarantined: 0,
      pending_call_cancels: 0,
      skipped_unmapped_records: 0
    };
  }

  const mappings = await mapLegacyPairwiseContacts(supabase, legacyPeerIds);
  return migrateLegacyDataToPairwise({ localUserId, mappings });
}
