/**
 * Resolve the grant presented by an authenticated Inbox sender.
 * Dependencies are injected so the exact same grant boundary can run in a
 * page or SharedWorker without depending on signaling/UI state.
 */
export async function resolveSupabaseInboxSenderGrant({
  payload,
  localUserId,
  getPeerIdentity,
  resolveGrant,
  onDebug = () => {}
} = {}) {
  const peer = String(payload?.from || "нет").slice(0, 10);
  if (typeof localUserId !== "string" ||
      typeof payload?.from !== "string" ||
      payload.from === localUserId ||
      payload.to !== localUserId ||
      typeof getPeerIdentity !== "function" ||
      typeof resolveGrant !== "function") {
    return { ok: false, code: "INVALID_SENDER_OR_RECIPIENT", peer };
  }

  try {
    await getPeerIdentity(payload.from);
  } catch (error) {
    return { ok: false, code: "IDENTITY_NOT_FOUND", detail: error?.message || String(error), peer };
  }

  // Older authenticated envelopes may omit the claimed ID. The local resolver
  // may recover it only when exactly one locally issued invitation is active
  // for this sender; zero or multiple matches remain rejected.
  const receivedId = payload.grant_id ?? payload.invitation_id ?? null;
  let resolved;
  try {
    resolved = await resolveGrant(payload.from, receivedId);
  } catch (error) {
    return { ok: false, code: "INVITATION_CHECK_FAILED", detail: error?.message || String(error), peer };
  }
  if (!resolved?.ok) {
    return {
      ok: false,
      code: resolved?.code || "INVITATION_CHECK_FAILED",
      ...(typeof receivedId === "string" && receivedId ? { grant_id: receivedId.slice(0, 12) } : {}),
      peer
    };
  }
  if (resolved.source === "local_lookup") {
    onDebug("[Supabase v1] grant_id восстановлен по локальному приглашению: peer=" + peer +
      "; claimed_grant_id=" + (typeof receivedId === "string" && receivedId ? receivedId.slice(0, 12) : "missing") +
      "; resolved_grant_id=" + String(resolved.grant_id || "").slice(0, 12) +
      "; source=locally_issued_and_activated_invitation.");
  }
  return { ok: true, code: resolved.code, grant_id: String(resolved.grant_id || "").slice(0, 12), peer };
}
