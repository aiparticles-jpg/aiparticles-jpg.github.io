#!/usr/bin/env node
"use strict";
import assert from "node:assert/strict";
import { isActiveInvitationGrant, resolveActiveInvitationGrant } from "../../js/supabase-grant-validation.mjs";

const peer = "67a312fc-d135-40f6-9b6c-b958c373e86b";
const invitationIssuedByReceiver = {
  id: "receiver-issued-invitation",
  activations: [{ user_id: peer, status: "pending" }],
  revoked: false
};
const contactGrantIssuedBySender = "sender-issued-invitation";

// The two directions have different grant IDs; the incoming grant is valid
// when the peer activated the invitation issued by this device.
assert.notEqual(invitationIssuedByReceiver.id, contactGrantIssuedBySender);
assert.equal(isActiveInvitationGrant(invitationIssuedByReceiver, peer), true);
assert.equal(isActiveInvitationGrant(invitationIssuedByReceiver, "different-peer"), false);
assert.equal(isActiveInvitationGrant({ ...invitationIssuedByReceiver, revoked: true }, peer), false);
assert.equal(isActiveInvitationGrant({ ...invitationIssuedByReceiver, activations: [] }, peer), false);
assert.equal(isActiveInvitationGrant(null, peer), false);
console.log("PASS: incoming grant validation uses this device's activated invitation, independently of the contact's reverse-direction grant.");


// Resolve the incoming grant from the receiver's own invitation ledger when
// the contact's single legacy grant_id was overwritten by a reverse invite.
const reverseInvitation = {
  id: "receiver-issued-invitation",
  activations: [{ user_id: peer, status: "pending" }],
  revoked: false
};
assert.deepEqual(
  resolveActiveInvitationGrant([reverseInvitation], peer, contactGrantIssuedBySender),
  {
    ok: true,
    code: "GRANT_ID_RECOVERED_FROM_LOCAL_INVITATION",
    grant_id: reverseInvitation.id,
    source: "local_lookup"
  }
);
assert.deepEqual(
  resolveActiveInvitationGrant([reverseInvitation], peer, reverseInvitation.id),
  { ok: true, code: "GRANT_VALID", grant_id: reverseInvitation.id, source: "claimed_id" }
);
assert.equal(resolveActiveInvitationGrant([], peer, contactGrantIssuedBySender).code, "SENDER_NOT_ACTIVATED");
assert.equal(resolveActiveInvitationGrant([
  reverseInvitation,
  { ...reverseInvitation, id: "another-active-invitation" }
], peer, contactGrantIssuedBySender).code, "AMBIGUOUS_ACTIVE_GRANTS");
assert.equal(resolveActiveInvitationGrant([
  { ...reverseInvitation, revoked: true }
], peer, contactGrantIssuedBySender).ok, false);
assert.equal(resolveActiveInvitationGrant([
  { ...reverseInvitation, activations: [{ user_id: "different-peer" }] }
], peer, contactGrantIssuedBySender).ok, false);
console.log("PASS: directional grant fallback accepts only the unique locally issued invitation activated by this sender; missing and ambiguous grants remain rejected.");
