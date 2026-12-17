import test from "node:test";
import assert from "node:assert/strict";
import { acceptSupabaseInboxContact } from "../js/supabase-inbox-contact-domain.mjs";

const record = {
  sender_id: "11111111-1111-4111-8111-111111111111",
  recipient_id: "22222222-2222-4222-8222-222222222222"
};
const message = {
  type: "contact_accept", seq: "1",
  body: {
    invitation_id: "a".repeat(43),
    user_id: record.sender_id,
    request_id: "33333333-3333-4333-8333-333333333333",
    display_name: "Алиса"
  }
};
const issued = { id: message.body.invitation_id, secret: "b".repeat(43), created_at: 1000, local_contact_name: "" };

function deps(overrides = {}) {
  const calls = [];
  const values = {
    getIssuedInvitation: async id => { calls.push(["getIssuedInvitation", id]); return issued; },
    consumeIssuedInvitation: async args => { calls.push(["consumeIssuedInvitation", args]); return { accepted: true, duplicate: false }; },
    getContact: async id => { calls.push(["getContact", id]); return null; },
    listContacts: async () => [],
    saveContact: async value => { calls.push(["saveContact", value]); return value; },
    now: () => 2000,
    ...overrides
  };
  return { values, calls };
}

test("valid contact_accept consumes invitation and persists contact", async () => {
  const { values, calls } = deps();
  const result = await acceptSupabaseInboxContact({ record, message, expectedInvitationId: message.body.invitation_id, localUserId: record.recipient_id, ...values });
  assert.equal(result.accepted, true);
  assert.equal(result.contact.user_id, record.sender_id);
  assert.equal(result.contact.name, "Алиса");
  assert.equal(result.contact.invitation_id, issued.secret);
  assert.equal(calls.filter(call => call[0] === "saveContact").length, 1);
});

test("issued local contact name takes precedence over display name", async () => {
  const { values } = deps({ getIssuedInvitation: async () => ({ ...issued, local_contact_name: "Мой контакт" }) });
  const result = await acceptSupabaseInboxContact({ record, message, expectedInvitationId: message.body.invitation_id, localUserId: record.recipient_id, ...values });
  assert.equal(result.contact.name, "Мой контакт");
});

test("generates the next contact name when no name is available", async () => {
  const { values } = deps({ getIssuedInvitation: async () => ({ ...issued, local_contact_name: "" }) });
  const result = await acceptSupabaseInboxContact({
    record, message: { ...message, body: { ...message.body, display_name: "" } },
    expectedInvitationId: message.body.invitation_id, localUserId: record.recipient_id, ...values,
    listContacts: async () => [{ name: "Новый контакт 4" }, { name: "Новый контакт 2" }]
  });
  assert.equal(result.contact.name, "Новый контакт 5");
});

test("invalid recipient or sender payload has no side effects", async () => {
  const { values, calls } = deps();
  const result = await acceptSupabaseInboxContact({
    record: { ...record, recipient_id: record.sender_id }, message,
    expectedInvitationId: message.body.invitation_id, localUserId: record.recipient_id, ...values
  });
  assert.equal(result.accepted, false);
  assert.equal(calls.length, 0);
});

test("unavailable invitation is rejected before activation or contact write", async () => {
  const { values, calls } = deps({ getIssuedInvitation: async () => null });
  const result = await acceptSupabaseInboxContact({ record, message, expectedInvitationId: message.body.invitation_id, localUserId: record.recipient_id, ...values });
  assert.equal(result.code, "INVITATION_UNAVAILABLE");
  assert.equal(calls.some(call => call[0] === "saveContact"), false);
});

test("mismatched decrypted invitation ID is rejected before activation", async () => {
  const { values, calls } = deps();
  const result = await acceptSupabaseInboxContact({ record, message, expectedInvitationId: "c".repeat(43), localUserId: record.recipient_id, ...values });
  assert.equal(result.code, "INVALID_INVITATION_PAYLOAD");
  assert.equal(calls.length, 0);
});

test("failed invitation activation does not write a contact", async () => {
  const { values, calls } = deps({ consumeIssuedInvitation: async () => ({ accepted: false }) });
  const result = await acceptSupabaseInboxContact({ record, message, expectedInvitationId: message.body.invitation_id, localUserId: record.recipient_id, ...values });
  assert.equal(result.code, "INVITATION_ALREADY_USED");
  assert.equal(calls.some(call => call[0] === "saveContact"), false);
});


test("legacy issued invitation with id-only key is accepted using the invitation id as shared secret", async () => {
  const { values, calls } = deps({
    getIssuedInvitation: async () => ({ id: message.body.invitation_id, created_at: 1000, local_contact_name: "Старый контакт" })
  });
  const result = await acceptSupabaseInboxContact({
    record, message, expectedInvitationId: message.body.invitation_id,
    localUserId: record.recipient_id, ...values
  });
  assert.equal(result.accepted, true);
  assert.equal(result.contact.invitation_id, message.body.invitation_id);
  assert.equal(result.contact.grant_id, message.body.invitation_id);
  assert.equal(calls.some(call => call[0] === "saveContact"), true);
});
