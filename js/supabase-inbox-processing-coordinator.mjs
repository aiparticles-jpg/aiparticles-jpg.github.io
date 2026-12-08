import {
  isAcceptedInboxProcessingResult,
  shouldAdvanceInboxSenderSequence,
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
  if (!isAcceptedInboxProcessingResult(result)) return { ok: false, reason: "not-accepted" };

  let senderSequenceAdvanced = false;
  if (shouldAdvanceInboxSenderSequence(result, sequenceInspection)) {
    const status = await advanceSenderSequence(senderId, senderSequence);
    if (status !== "advanced" && status !== "duplicate") {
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
