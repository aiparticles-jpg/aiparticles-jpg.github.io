/**
 * Decide whether a durable Inbox quarantine record is worth replaying.
 * Retry decisions are deliberately bounded for permanent validation failures.
 */
export function shouldRetrySupabaseInboxQuarantine({
  reason, retryAlreadyAttempted = false, keySetChanged = false, attempts = 0
} = {}) {
  if (keySetChanged) return true;
  if (reason === "sender_sequence_gap") return true;
  if (reason === "unknown_message_type" || reason === "invalid_message_body" || reason === "invalid_key_recovery") {
    return !retryAlreadyAttempted;
  }
  if (reason === "aes_gcm_decrypt_failed") return Number(attempts) <= 1;
  return false;
}
