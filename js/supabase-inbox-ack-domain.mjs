/**
 * Decision gates shared by the SharedWorker Inbox runtime and its tests.
 * These helpers deliberately make no storage or transport changes themselves.
 */
export function isAuthorizedInboxProcessorAck({ pendingPort, messagePort, processorPort } = {}) {
  return !!pendingPort && pendingPort === messagePort && messagePort === processorPort;
}
export function isAcceptedInboxProcessingResult(result) {
  return result === true || result === "QUARANTINED";
}
export function shouldAdvanceInboxSenderSequence(result, sequenceInspection) {
  return result === true && sequenceInspection?.status === "next";
}
export function shouldCommitInboxRecipientCursor(result, quarantineReplay = false) {
  return !quarantineReplay && isAcceptedInboxProcessingResult(result);
}
