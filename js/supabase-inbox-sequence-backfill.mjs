/**
 * Replay older durable Inbox rows for one sender until the sender sequence
 * immediately preceding a quarantined gap is restored.
 */
export async function replaySupabaseSenderSequenceBackfill({
  rows, senderId, targetSequence, readIncomingSequence, processRecord
} = {}) {
  if (!Array.isArray(rows) || typeof senderId !== "string" ||
      !/^[1-9][0-9]*$/.test(String(targetSequence || "")) ||
      typeof readIncomingSequence !== "function" || typeof processRecord !== "function") {
    throw new TypeError("Sender-sequence backfill requires ordered rows and processing dependencies.");
  }
  const target = BigInt(targetSequence);
  let incoming = BigInt(await readIncomingSequence(senderId));
  const before = incoming.toString();
  let attempted = 0;
  let advanced = 0;
  let skippedDuplicates = 0;
  for (const row of rows) {
    if (incoming + 1n >= target) break;
    if (String(row?.sender_id || "").toLowerCase() !== senderId.toLowerCase()) continue;
    attempted++;
    const outcome = await processRecord(row);
    if (outcome === "DUPLICATE") skippedDuplicates++;
    const next = BigInt(await readIncomingSequence(senderId));
    if (next > incoming) advanced++;
    incoming = next;
  }
  return {
    before,
    after: incoming.toString(),
    attempted,
    skippedDuplicates,
    advanced,
    ready: incoming + 1n === target
  };
}
