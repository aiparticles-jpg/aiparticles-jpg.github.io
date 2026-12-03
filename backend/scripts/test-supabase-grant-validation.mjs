#!/usr/bin/env node
"use strict";
import assert from "node:assert/strict";
import { isActiveInvitationGrant } from "../../js/supabase-grant-validation.mjs";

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
