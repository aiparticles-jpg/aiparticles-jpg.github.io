import test from "node:test";
import assert from "node:assert/strict";
import {
  findDiagnosticContact,
  summarizeDiagnosticInvitations,
  countDiagnosticContactRedemptions
} from "../js/diagnostic-contact-summary.mjs";

const contacts = [
  { contact_surrogate: "0000000000000001", display_name: "Алиса", invitation_hashes: ["hash-a"] },
  { contact_surrogate: "0000000000000002", display_name: "Борис", invitation_hashes: ["hash-b", "hash-c"] }
];

test("diagnostic contact search defaults to the first contact and finds names case-insensitively", () => {
  assert.equal(findDiagnosticContact(contacts).display_name, "Алиса");
  assert.equal(findDiagnosticContact(contacts, "БОР").display_name, "Борис");
  assert.equal(findDiagnosticContact(contacts, "missing"), null);
  assert.equal(findDiagnosticContact([], ""), null);
});

test("diagnostic invitation counts count locally created invitations and redeemed fingerprints", () => {
  const invitations = [
    { invitation_id: "a", invitation_hash: "hash-a" },
    { invitation_id: "b", invitation_hash: "hash-b" },
    { invitation_id: "pending", invitation_hash: "hash-pending" }
  ];
  const summary = summarizeDiagnosticInvitations(contacts, invitations);
  assert.equal(summary.created, 3);
  assert.equal(summary.redeemed, 2);
  assert.deepEqual([...summary.redeemedInvitationIds], ["a", "b"]);
  assert.equal(countDiagnosticContactRedemptions(contacts[1], invitations), 1);
});

test("diagnostic invitation counts ignore hashes not represented by local created invitations", () => {
  const summary = summarizeDiagnosticInvitations(contacts, [
    { invitation_id: "a", invitation_hash: "hash-a" }
  ]);
  assert.equal(summary.created, 1);
  assert.equal(summary.redeemed, 1);
});

test("diagnostics markup orders contacts before microphones and cameras last", async () => {
  const { readFile } = await import("node:fs/promises");
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const contactsIndex = html.indexOf('class="event-log-panel diagnostic-contacts-panel"');
  const microphonesIndex = html.indexOf('class="event-log-panel microphone-devices-panel"');
  const camerasIndex = html.indexOf('class="event-log-panel camera-devices-panel"');
  assert.ok(contactsIndex >= 0 && contactsIndex < microphonesIndex && microphonesIndex < camerasIndex);
  assert.match(html, /id="diagnostic-contact-search"/);
  assert.match(html, /id="diagnostic-contact-details"/);
});
