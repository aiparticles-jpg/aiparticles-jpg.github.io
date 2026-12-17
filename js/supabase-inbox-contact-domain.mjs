const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Atomically activates an issued invitation and persists the first contact.
 * All storage operations are injected so the exact transition is testable and
 * can run in the SharedWorker without depending on page/UI state.
 */
export async function acceptSupabaseInboxContact({
  record, message, expectedInvitationId, localUserId, getIssuedInvitation, consumeIssuedInvitation,
  getContact, listContacts, saveContact, now = Date.now
} = {}) {
  if (!record || typeof record.sender_id !== "string" ||
      typeof record.recipient_id !== "string" ||
      typeof expectedInvitationId !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(expectedInvitationId) ||
      record.recipient_id.toLowerCase() !== String(localUserId || "").toLowerCase() ||
      !UUID_RE.test(record.sender_id) ||
      !message || message.type !== "contact_accept" || message.seq !== "1" ||
      typeof getIssuedInvitation !== "function" ||
      typeof consumeIssuedInvitation !== "function" ||
      typeof getContact !== "function" || typeof listContacts !== "function" ||
      typeof saveContact !== "function") {
    return { accepted: false, code: "INVALID_CONTACT_ACCEPT" };
  }

  const body = message.body;
  const invitationId = body.invitation_id;
  if (typeof invitationId !== "string" || invitationId !== expectedInvitationId ||
      typeof body.user_id !== "string" ||
      body.user_id.toLowerCase() !== record.sender_id.toLowerCase() ||
      !UUID_RE.test(body.user_id) ||
      typeof body.request_id !== "string" ||
      !/^[0-9a-f-]{36}$/i.test(body.request_id)) {
    return { accepted: false, code: "INVALID_INVITATION_PAYLOAD" };
  }

  const issued = await getIssuedInvitation(invitationId);
  const invitationSecret = typeof issued?.secret === "string" && /^[A-Za-z0-9_-]{43}$/.test(issued.secret)
    ? issued.secret
    : typeof issued?.id === "string" && /^[A-Za-z0-9_-]{43}$/.test(issued.id)
      ? issued.id : null;
  if (!issued || issued.revoked || !invitationSecret || invitationSecret !== invitationId) {
    return { accepted: false, code: "INVITATION_UNAVAILABLE" };
  }

  const activation = await consumeIssuedInvitation({
    invitationId: issued.id, userId: body.user_id, requestId: body.request_id
  });
  if (!activation?.accepted) return { accepted: false, code: "INVITATION_ALREADY_USED" };

  const existing = await getContact(record.sender_id);
  let name = String(issued.local_contact_name || existing?.name || body.display_name || "").trim().slice(0, 60);
  if (!name) {
    const contacts = await listContacts();
    let maxNumber = 0;
    for (const contact of contacts || []) {
      const match = /^Новый контакт\s+(\d+)$/i.exec(String(contact?.name || "").trim());
      if (match) maxNumber = Math.max(maxNumber, Number(match[1]) || 0);
    }
    name = "Новый контакт " + (maxNumber + 1);
  }

  const acceptedAt = new Date(now()).toISOString();
  const contact = {
    ...(existing || {}),
    user_id: record.sender_id.toLowerCase(),
    name,
    invitation_id: invitationSecret,
    grant_id: issued.id,
    shared_secret_created_at: Number(issued.created_at) || now(),
    supabase_contact_accepted_at: acceptedAt,
    supabase_invitation_redeemed_at: acceptedAt,
    last_interaction_at: existing?.last_interaction_at || acceptedAt,
    ...(typeof body.push_subscription_id === "string" && body.push_subscription_id.trim()
      ? { push_subscription_id: body.push_subscription_id.trim() } : {})
  };
  const saved = await saveContact(contact);
  return { accepted: true, duplicate: !!activation.duplicate, contact: saved || contact };
}
