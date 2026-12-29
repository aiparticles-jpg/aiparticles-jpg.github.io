import {
  decryptPairwiseRotationHeaderV3,
  decryptPairwisePayloadItemsV3,
  extractPairwiseCryptoEnvelopeV3
} from "./pairwise-rotation-envelope-v2.mjs?v=4";
import {
  decryptPairwiseRotationHeaderV2,
  decryptPairwiseRotationBodyV2,
  extractPairwiseCryptoEnvelopeV2
} from "./pairwise-rotation-envelope-legacy-v2.mjs?v=1";
import { unwrapPairwiseRotationKey } from "./pairwise-rotation-keys-v2.mjs?v=2";
import { hashPairwiseInvitationId } from "./pairwise-identity-client.mjs?v=26";

const INVITATION_ID_RE = /^[A-Za-z0-9_-]{43}$/;
const SURROGATE_RE = /^[0-9a-f]{16}$/;

export function validatePairwiseContactLinkedMessage(message, invitationId) {
  if (!message || message.type !== "PAIRWISE_CONTACT_LINKED" ||
      !message.body || typeof message.body !== "object" || Array.isArray(message.body)) {
    throw new Error("invalid_pairwise_contact_link_message");
  }
  const body = message.body;
  const keys = Object.keys(body).sort();
  if (body.invitation_id !== invitationId ||
      (keys.length !== 1 && keys.length !== 2) ||
      (keys.length === 1 && keys[0] !== "invitation_id") ||
      (keys.length === 2 && !(keys[0] === "display_name" && keys[1] === "invitation_id"))) {
    throw new Error("invalid_pairwise_contact_link_message");
  }
  if (Object.prototype.hasOwnProperty.call(body, "display_name")) {
    const value = body.display_name;
    if (typeof value !== "string" || value.length > 40 || value.trim() !== value ||
        /[\u0000-\u001f\u007f]/.test(value)) {
      throw new Error("invalid_pairwise_contact_link_display_name");
    }
    return value || undefined;
  }
  return undefined;
}


/** Resolve the first encrypted link message from an unknown sender. */
export async function resolveUnlinkedPairwiseContactV2(row, {
  listIssuedPairwiseInvitations,
  savePairwiseContact,
  deletePairwiseContact,
  isContactBlocked = () => false,
  onDiagnostic = () => {}
} = {}) {
  if (!row || typeof row.sender_surrogate !== "string" ||
      !SURROGATE_RE.test(row.sender_surrogate) ||
      typeof listIssuedPairwiseInvitations !== "function" ||
      typeof savePairwiseContact !== "function" ||
      typeof deletePairwiseContact !== "function") {
    return null;
  }
  let envelope, legacyV2 = false, rotationItem = null;
  try {
    if (row.payload?.v === 2) {
      envelope = extractPairwiseCryptoEnvelopeV2(row.payload);
      legacyV2 = true;
      if (typeof envelope.rotation !== "string") return null;
    } else {
      envelope = extractPairwiseCryptoEnvelopeV3(row.payload);
      rotationItem = envelope.items[0];
      if (rotationItem?.type !== "rotation") return null;
    }
  } catch { return null; }
  const senderSurrogate = row.sender_surrogate;
  if (isContactBlocked(senderSurrogate)) return null;

  const issued = await listIssuedPairwiseInvitations();
  const candidates = issued.filter(item =>
    typeof item?.invitation_id === "string" && INVITATION_ID_RE.test(item.invitation_id) &&
    typeof item.creator_public_key === "string" && item.creator_private_key?.type === "private"
  );
  onDiagnostic("[Pairwise link] неизвестный sender=" + senderSurrogate.slice(0, 8) +
    "; issued RSA invitations=" + candidates.length + "; inbox_seq=" + String(row.inbox_seq) + ".");
  if (!candidates.length) return null;

  const matches = [];
  const failureStages = [];
  for (const invitation of candidates) {
    for (const localIsCanonicalA of [false, true]) {
      let stage = "rotation-header";
      try {
        const header = legacyV2
          ? await decryptPairwiseRotationHeaderV2({
              symmetricKey: invitation.invitation_id, localIsCanonicalA,
              senderSeq: String(row.sender_seq), envelope
            })
          : await decryptPairwiseRotationHeaderV3({
              symmetricKey: invitation.invitation_id, localIsCanonicalA,
              senderSeq: String(row.sender_seq), item: rotationItem
            });
        stage = "rsa-key-unwrap";
        const nextSecret = await unwrapPairwiseRotationKey(
          invitation.creator_private_key, header.wrapped_symmetric_key
        );
        stage = "rotation-payload";
        const message = legacyV2
          ? await decryptPairwiseRotationBodyV2({
              symmetricKey: nextSecret, localIsCanonicalA,
              senderSeq: String(row.sender_seq), envelope
            })
          : (await decryptPairwisePayloadItemsV3({
              symmetricKey: nextSecret, localIsCanonicalA,
              senderSeq: String(row.sender_seq), envelope,
              rotationCiphertext: rotationItem.data
            })).message;
        stage = "link-message-validation";
        const responseDisplayName = validatePairwiseContactLinkedMessage(
          message, invitation.invitation_id
        );
        matches.push({ invitation, localIsCanonicalA, header, responseDisplayName });
      } catch (error) {
        const name = String(error?.name || "Error").replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 32);
        failureStages.push(stage + ":" + (name || "Error"));
      }
    }
  }
  if (!matches.length) {
    onDiagnostic("[Pairwise link] первое rotation-приглашение не прошло проверку; checked=" +
      (candidates.length * 2) + "; failures=" + failureStages.join(",") +
      "; sender_seq=" + String(row.sender_seq) + "; inbox_seq=" + String(row.inbox_seq) + ".");
    return null;
  }
  if (matches.length !== 1) throw new Error("ambiguous_pairwise_contact_linked_secret");
  if (isContactBlocked(senderSurrogate)) return null;

  const match = matches[0];
  const bootstrap = match.invitation.invitation_id;
  const invitationHash = await hashPairwiseInvitationId(bootstrap);
  const saved = await savePairwiseContact({
    contact_surrogate: senderSurrogate,
    invitation_hashes: [invitationHash],
    ...(typeof match.responseDisplayName === "string" && match.responseDisplayName
      ? { display_name: match.responseDisplayName }
      : (typeof match.invitation.local_contact_name === "string" && match.invitation.local_contact_name
        ? { display_name: match.invitation.local_contact_name } : {})),
    current_outgoing_secret: bootstrap,
    local_is_canonical_a: match.localIsCanonicalA,
    peer_proposed_keys: [bootstrap],
    own_rsa_public_key: match.invitation.creator_public_key,
    own_rsa_private_key: match.invitation.creator_private_key,
    own_rsa_private_keys: [{
      public_key: match.invitation.creator_public_key,
      private_key: match.invitation.creator_private_key
    }],
    peer_rsa_public_key: match.header.new_public_key,
    outgoing_rotation_required: true
  }, { generateDisplayNameIfEmpty: true });
  if (isContactBlocked(senderSurrogate)) {
    await deletePairwiseContact(senderSurrogate);
    return null;
  }
  onDiagnostic("[Pairwise link] аутентифицирован новый контакт; surrogate=" +
    saved.contact_surrogate.slice(0, 8) + "; role=" + String(saved.local_is_canonical_a) + ".");
  return saved;
}
