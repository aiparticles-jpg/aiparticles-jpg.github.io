const POSITIVE_SEQUENCE_RE = /^[1-9][0-9]*$/;
const CURSOR_RE = /^(0|[1-9][0-9]*)$/;

/**
 * Pure Inbox ordering gate shared by the page implementation and future worker.
 * It deliberately does not read storage, decrypt, mutate contacts, or advance cursors.
 */
export function validateSupabaseInboxRecord(record, userId) {
  if (!record || record.recipient_id !== userId ||
      typeof record.sender_id !== "string" ||
      typeof record.created_at !== "string" ||
      Number.isNaN(Date.parse(record.created_at))) {
    return null;
  }

  const recipientSeq = String(record.recipient_seq ?? "");
  if (!POSITIVE_SEQUENCE_RE.test(recipientSeq)) {
    return null;
  }
  return { recipientSeq };
}

/** Compare a previously validated row with the durable recipient cursor. */
export function inspectSupabaseInboxSequence(recipientSeq, cursor, replay = false) {
  if (!POSITIVE_SEQUENCE_RE.test(String(recipientSeq ?? ""))) {
    return { status: "invalid" };
  }
  const cursorValue = String(cursor ?? "0");
  if (!CURSOR_RE.test(cursorValue)) {
    throw new TypeError("A valid Supabase Inbox cursor is required.");
  }

  if (replay) {
    return { status: "ready", recipientSeq };
  }

  const current = BigInt(cursorValue);
  const incoming = BigInt(recipientSeq);
  if (incoming <= current) {
    return { status: "already_processed", recipientSeq };
  }
  if (incoming !== current + 1n) {
    return {
      status: "gap",
      recipientSeq,
      expected: (current + 1n).toString()
    };
  }
  return { status: "ready", recipientSeq: String(recipientSeq) };
}

export function inspectSupabaseInboxRecord(record, { userId, cursor, replay = false } = {}) {
  const validated = validateSupabaseInboxRecord(record, userId);
  if (!validated) return { status: "invalid" };
  return inspectSupabaseInboxSequence(validated.recipientSeq, cursor, replay);
}

/** Preserve the production key-slot precedence exactly; do not deduplicate slots. */
export function getSupabaseInboxKeyCandidates(contact) {
  return [
    ["pending_secret", contact?.pending_secret],
    ["invitation_id", contact?.invitation_id],
    ["previous_secret", contact?.previous_secret],
    ...(Array.isArray(contact?.historical_secrets)
      ? contact.historical_secrets.map((item, index) => ["historical_secret_" + index, item?.secret])
      : [])
  ].filter(([, value]) => typeof value === "string" && !!value);
}
