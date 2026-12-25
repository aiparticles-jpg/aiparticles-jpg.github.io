import assert from "node:assert/strict";
import { chromium } from "playwright";

const baseUrl = process.env.VOICELINK_BASE_URL || "http://127.0.0.1:4173/";
const browser = await chromium.launch({ headless: true, args: ["--ignore-certificate-errors"] });
try {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  await page.goto(new URL("tests/pairwise-local-store-harness.html", baseUrl).href);
  const result = await page.evaluate(async () => {
    const store = await import("/js/local-store.js?invitation-outbox-integration=1");
    const identity = await import("/js/pairwise-identity-client.mjs?invitation-outbox-integration=1");
    const flow = await import("/js/pairwise-invitation-flow-v2.mjs?invitation-outbox-integration=1");
    const client = await import("/js/pairwise-inbox-client-v2.mjs?invitation-outbox-integration=2");
    const rotation = await import("/js/pairwise-rotation-envelope-v2.mjs?invitation-outbox-integration=1");
    const resolver = await import("/js/pairwise-unlinked-contact-v2.mjs?invitation-outbox-integration=1");

    const creatorSupabase = {
      auth: { getSession: async () => ({ data: { session: { access_token: "A".repeat(32) } }, error: null }) },
      functions: { invoke: async () => ({ data: { ok: true }, error: null }) }
    };
    const invitation = await identity.createPairwiseInvitation(creatorSupabase);
    await store.saveIssuedPairwiseInvitation(
      invitation.invitation_id, "Creator contact", invitation.creator_key_material
    );

    const redeemerSupabase = {
      functions: { invoke: async (_name, options) => ({
        data: options.body.preview
          ? { ok: true, contact_surrogate: null }
          : { ok: true, contact_surrogate: "0123456789abcdef",
              local_is_canonical_a: false, pair_created: true },
        error: null
      }) }
    };
    const redeemed = await flow.resolveRedeemedPairwiseContact(
      redeemerSupabase, invitation, "Creator contact", []
    );
    const initialState = {
      bootstrapIsActive: redeemed.current_outgoing_secret === invitation.invitation_id,
      peerPublicKeyPresent: redeemed.peer_rsa_public_key === invitation.creator_key_material.publicKey,
      noPrematurePendingRotation: !redeemed.pending_rotation_header &&
        !redeemed.pending_rotation_secret && !redeemed.own_rsa_private_key
    };
    const saved = await store.savePairwiseContact(redeemed);

    const redeemerProfileName = "Профильное имя отправителя";
    let submitted = null;
    const transport = {
      rpc: async (name, args) => {
        if (name !== "submit_pairwise_message_v1") throw new Error("Unexpected RPC: " + name);
        submitted = args;
        return { data: {
          message_id: "integration-message-1", inbox_seq: "1",
          created_at: "2026-12-25T12:00:00.000Z"
        }, error: null };
      }
    };
    await client.queueAndSubmitPairwiseMessageV2(
      transport, saved, "PAIRWISE_CONTACT_LINKED",
      { invitation_id: invitation.invitation_id, profile_display_name: redeemerProfileName },
      "pairwise-contact-linked:" + invitation.invitation_id
    );
    const drain = await client.retryPairwiseOutboxMessagesV2(
      transport, saved, null, null, () => true
    );
    if (!submitted) throw new Error("Outbox did not submit the first link message: " + JSON.stringify(drain));
    const creatorInvitation = (await store.listIssuedPairwiseInvitations())
      .find(item => item.invitation_id === invitation.invitation_id);
    const envelope = submitted?.p_payload;
    const senderSeq = String(submitted?.p_sender_seq);
    const receivedRotationHeader = await rotation.decryptPairwiseRotationHeaderV2({
      symmetricKey: invitation.invitation_id,
      localIsCanonicalA: true,
      senderSeq,
      envelope
    });
    const serverPermissionCiphertext = "v2.x." + "A".repeat(86);
    const receiverSurrogate = "fedcba9876543210";
    const inboxRows = await client.fetchPairwiseInboxV2({
      rpc: async (name, args) => {
        if (name !== "fetch_pairwise_inbox_v1") throw new Error("Unexpected Inbox RPC: " + name);
        return { data: [{
          message_id: "integration-message-1",
          inbox_seq: "1",
          sender_surrogate: receiverSurrogate,
          sender_seq: senderSeq,
          payload: { ...envelope, push_permission_ciphertext: serverPermissionCiphertext },
          created_at: "2026-12-25T12:00:00.000Z"
        }], error: null };
      }
    }, []);
    if (inboxRows.length !== 1) throw new Error("Production Inbox adapter did not return the rotation row.");
    const receivedPayloadKeys = Object.keys(inboxRows[0].payload).sort();
    const resolverDiagnostics = [];
    const resolvedContact = await resolver.resolveUnlinkedPairwiseContactV2(inboxRows[0], {
      listIssuedPairwiseInvitations: () => store.listIssuedPairwiseInvitations(),
      savePairwiseContact: contact => store.savePairwiseContact(contact),
      deletePairwiseContact: surrogate => store.deletePairwiseContact(surrogate),
      isContactBlocked: () => false,
      onDiagnostic: message => resolverDiagnostics.push(message)
    });
    if (!resolvedContact) throw new Error("Production unknown-sender resolver did not create the contact.");
    const message = await client.decryptPairwiseInboxRowV2(resolvedContact, inboxRows[0]);
    const finalContact = await store.getPairwiseContact(receiverSurrogate);
    return {
      initialState,
      drainStatus: drain[0]?.status,
      senderSeq,
      hasRotation: typeof envelope?.rotation === "string",
      receivedPayloadKeys,
      transportPermissionPreserved: inboxRows[0].push_permission_ciphertext === serverPermissionCiphertext,
      contactResolved: resolvedContact.contact_surrogate === receiverSurrogate,
      creatorStoredRedeemerProfileName: finalContact.display_name === redeemerProfileName,
      resolvedRole: resolvedContact.local_is_canonical_a,
      peerRotationKeyPresent: resolvedContact.peer_rsa_public_key === receivedRotationHeader.new_public_key,
      resolverDiagnosticsCount: resolverDiagnostics.length,
      invitationId: invitation.invitation_id,
      messageType: message.type,
      messageBody: message.body,
      creatorPrivateKeyPersisted: creatorInvitation.creator_private_key?.type === "private",
      creatorOutgoingRotationStillRequired: finalContact.outgoing_rotation_required === true &&
        !finalContact.pending_rotation_header &&
        finalContact.outgoing_key_created_at == null,
      creatorInvitationFingerprintStored: Array.isArray(finalContact.invitation_hashes) &&
        finalContact.invitation_hashes.includes(await identity.hashPairwiseInvitationId(invitation.invitation_id))
    };
  });

  assert.deepEqual(result.initialState, {
    bootstrapIsActive: true, peerPublicKeyPresent: true, noPrematurePendingRotation: true
  });
  assert.equal(result.drainStatus, "sent");
  assert.ok(Number(result.senderSeq) >= 0);
  assert.equal(result.hasRotation, true);
  assert.deepEqual(result.receivedPayloadKeys, ["data", "push_permission_ciphertext", "rotation", "v"]);
  assert.equal(result.transportPermissionPreserved, true);
  assert.equal(result.contactResolved, true);
  assert.equal(result.creatorStoredRedeemerProfileName, true);
  assert.equal(result.resolvedRole, true);
  assert.equal(result.peerRotationKeyPresent, true);
  assert.ok(result.resolverDiagnosticsCount >= 2);
  assert.equal(result.messageType, "PAIRWISE_CONTACT_LINKED");
  assert.deepEqual(result.messageBody, { invitation_id: result.invitationId, profile_display_name: "Профильное имя отправителя" });
  assert.equal(result.creatorPrivateKeyPersisted, true);
  assert.equal(result.creatorOutgoingRotationStillRequired, true);
  assert.equal(result.creatorInvitationFingerprintStored, true);
  console.log("PASS: invitation redemption -> IndexedDB -> real Outbox preparation -> production unknown-sender resolver -> production Inbox decrypt");
} finally {
  await browser.close();
}
