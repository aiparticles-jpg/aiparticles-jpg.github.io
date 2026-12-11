import {
  isAcceptedInboxProcessingResult,
  shouldCommitInboxRecipientCursor
} from "./supabase-inbox-ack-domain.mjs";

export async function awaitInboxProcessorAckAndCommit({
  requestPageProcessing,
  result: initialResult,
  sequenceInspection,
  quarantineReplay = false,
  senderId,
  senderSequence,
  recipientSequence,
  advanceSenderSequence,
  commitSenderSequence = null,
  commitRecipientCursor,
  readRecipientCursor
}) {
  // A Worker-side successful result means durable domain work is ready, not
  // that the page has acknowledged its UI/protocol handoff. Every accepted
  // non-quarantine event must still receive the active page processor ACK.
  const result = initialResult === "QUARANTINED"
    ? initialResult
    : initialResult === true || initialResult === null
      ? await requestPageProcessing()
      : initialResult;
  // A replay that still fails domain validation is NOT a successful restore.
  // In particular, QUARANTINED must remain durable so a sender-sequence gap
  // cannot silently delete the only copy of the blocked Inbox record.
  if (quarantineReplay && result === "QUARANTINED") {
    return { ok: false, reason: "still-quarantined" };
  }
  if (!isAcceptedInboxProcessingResult(result)) return { ok: false, reason: "not-accepted" };

  let senderSequenceAdvanced = false;
  const shouldCommitSenderSequence = result === true &&
    sequenceInspection?.status !== "duplicate" &&
    (sequenceInspection?.status === "next" || typeof commitSenderSequence === "function");
  if (shouldCommitSenderSequence) {
    const status = typeof commitSenderSequence === "function"
      ? await commitSenderSequence({ senderId, senderSequence, sequenceInspection })
      : await advanceSenderSequence(senderId, senderSequence);
    if (!["advanced", "duplicate", "deferred"].includes(status)) {
      return { ok: false, reason: "sender-sequence-not-advanced" };
    }
    senderSequenceAdvanced = status === "advanced";
  }

  let recipientCursorCommitted = false;
  if (shouldCommitInboxRecipientCursor(result, quarantineReplay)) {
    await commitRecipientCursor(recipientSequence);
    const committed = BigInt(await readRecipientCursor());
    if (committed < BigInt(recipientSequence)) {
      return { ok: false, reason: "recipient-cursor-not-committed" };
    }
    recipientCursorCommitted = true;
  }
  return { ok: true, senderSequenceAdvanced, recipientCursorCommitted };
}
