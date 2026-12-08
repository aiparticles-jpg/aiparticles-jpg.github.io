import { decryptSupabaseMessage } from "./supabase-protocol.mjs?v=2";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/** Worker-safe AES-GCM boundary for one durable Supabase Inbox row. */
export async function decryptSupabaseInboxEnvelope(record, sharedSecret) {
  if (!record || typeof record !== "object" ||
      typeof record.sender_id !== "string" || !UUID_RE.test(record.sender_id) ||
      typeof record.recipient_id !== "string" || !UUID_RE.test(record.recipient_id) ||
      typeof record.created_at !== "string" || Number.isNaN(Date.parse(record.created_at)) ||
      !record.payload || typeof record.payload !== "object" || Array.isArray(record.payload)) {
    throw new TypeError("Supabase inbox row is incomplete.");
  }
  if (typeof sharedSecret !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(sharedSecret)) {
    throw new TypeError("A 256-bit Base64URL shared secret is required.");
  }
  return decryptSupabaseMessage({ sharedSecret, senderId: record.sender_id, recipientId: record.recipient_id, envelope: record.payload });
}
