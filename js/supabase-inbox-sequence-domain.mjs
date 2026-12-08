/** Pure sender-sequence inspection shared by every Inbox event family. */
export function inspectSupabaseSenderSequence(state, sequenceValue) {
  const incomingText = String(state?.incoming ?? "0");
  const targetText = String(sequenceValue ?? "");
  if (!/^(0|[1-9][0-9]*)$/.test(incomingText) || !/^[1-9][0-9]*$/.test(targetText)) {
    throw new TypeError("Invalid sender sequence state or event sequence.");
  }
  const incoming = BigInt(incomingText);
  const target = BigInt(targetText);
  return {
    ...state,
    status: target <= incoming ? "duplicate" : target === incoming + 1n ? "next" : "gap",
    expected: (incoming + 1n).toString()
  };
}

/** The page must not advance sender sequence when the SharedWorker supplied the authenticated resolution. */
export function shouldPageAdvanceSupabaseSenderSequence({ sharedWorkerActive = false, workerResolution = null } = {}) {
  return !(sharedWorkerActive && !!workerResolution);
}
