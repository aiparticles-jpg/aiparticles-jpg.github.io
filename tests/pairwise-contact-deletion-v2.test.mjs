import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";
import { deletePairwiseContactV2 } from "../js/pairwise-identity-client.mjs";

const surrogate = "0123456789abcdef";

test("pair deletion calls the server RPC and accepts only a generic success result", async () => {
  const calls = [];
  const supabase = { async rpc(name, args) { calls.push({ name, args }); return { data: true, error: null }; } };
  const secret = "N".repeat(43);
  assert.equal(await deletePairwiseContactV2(supabase, surrogate, secret), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "delete_pairwise_contact_v1");
  assert.equal(calls[0].args.p_contact_surrogate, surrogate);
  assert.match(calls[0].args.p_key_fingerprint, /^[0-9a-f]{64}$/);
  assert.notEqual(calls[0].args.p_key_fingerprint, secret);
});

test("invalid local identifiers are rejected before contacting Supabase", async () => {
  let called = false;
  await assert.rejects(deletePairwiseContactV2({ async rpc() { called = true; } }, "invalid", "N".repeat(43)),
    /invalid_pairwise_contact_surrogate/);
  assert.equal(called, false);
});

test("server errors and unconfirmed results are never reported as successful deletion", async () => {
  const failure = new Error("network unavailable");
  await assert.rejects(deletePairwiseContactV2({ async rpc() { return { data: null, error: failure }; } }, surrogate),
    error => error === failure);
  await assert.rejects(deletePairwiseContactV2({ async rpc() { return { data: false, error: null }; } }, surrogate),
    /pairwise_contact_delete_not_confirmed/);
});


test("the app blocks Inbox processing, deletes on the server, then erases local contact data", async () => {
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
  const start = app.indexOf("async function deleteSelectedContact()");
  const end = app.indexOf("\n}\n\nlet importingContact", start);
  assert.ok(start >= 0 && end > start, "deleteSelectedContact must exist");
  const source = app.slice(start, end + 2);
  const calls = [];
  const context = {
    els: { peer: { value: "pairwise:" + surrogate }, confirmDeleteContact: { disabled: false } },
    state: { connecting: false, callStarted: false, peerPresent: false, outgoingCall: false, incomingCall: false },
    sharedInboxTransportActive: true,
    sharedInboxPort: {},
    isPairwiseUiPeer: () => true,
    getSupabaseClient: () => ({}),
    getPairwiseContact: async () => ({ shared_secret: "N".repeat(43) }),
    getMyInvitation: async () => "",
    fingerprintKeyMaterial: async () => "f".repeat(64),
    scrubPairwiseContactDiagnosticTraces: () => calls.push("scrub"),
    setPairwiseContactDeletionPhase: async type => { calls.push(type === "BEGIN_DELETE_PAIRWISE_CONTACT" ? "block" : "abort"); },
    deletePairwiseContactV2: async () => { calls.push("server-delete"); },
    deletePairwiseContactInWorker: async () => { calls.push("worker-delete"); },
    refreshContactOptions: async () => { calls.push("refresh"); },
    closeContactScreen: () => calls.push("close-screen"),
    clearError: () => calls.push("clear-error"),
    setStatus: () => calls.push("status"),
    showError: message => calls.push("error:" + message),
    closeContactDeleteScreen: () => calls.push("close-delete-screen"),
    updateCallButtons: () => calls.push("update-buttons")
  };
  await vm.runInNewContext(source + "\ndeleteSelectedContact()", context);
  assert.deepEqual(calls.slice(0, 5), ["block", "server-delete", "scrub", "worker-delete", "refresh"]);
  assert.ok(!calls.some(item => item.startsWith("error:")));
});

test("a failed server deletion leaves the local contact untouched", async () => {
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
  const start = app.indexOf("async function deleteSelectedContact()");
  const end = app.indexOf("\n}\n\nlet importingContact", start);
  assert.ok(start >= 0 && end > start);
  const source = app.slice(start, end + 2);
  const calls = [];
  const context = {
    els: { peer: { value: "pairwise:" + surrogate }, confirmDeleteContact: { disabled: false } },
    state: { connecting: false, callStarted: false, peerPresent: false, outgoingCall: false, incomingCall: false },
    sharedInboxTransportActive: true,
    sharedInboxPort: {},
    isPairwiseUiPeer: () => true,
    getSupabaseClient: () => ({}),
    getPairwiseContact: async () => ({ shared_secret: "N".repeat(43) }),
    getMyInvitation: async () => "",
    fingerprintKeyMaterial: async () => "f".repeat(64),
    scrubPairwiseContactDiagnosticTraces: () => calls.push("scrub"),
    setPairwiseContactDeletionPhase: async type => { calls.push(type === "BEGIN_DELETE_PAIRWISE_CONTACT" ? "block" : "abort"); },
    deletePairwiseContactV2: async () => { calls.push("server-delete"); throw new Error("network unavailable"); },
    deletePairwiseContactInWorker: async () => { calls.push("worker-delete"); },
    refreshContactOptions: async () => { calls.push("refresh"); },
    closeContactScreen: () => calls.push("close-screen"),
    clearError: () => calls.push("clear-error"),
    setStatus: () => calls.push("status"),
    showError: message => calls.push("error:" + message),
    closeContactDeleteScreen: () => calls.push("close-delete-screen"),
    updateCallButtons: () => calls.push("update-buttons")
  };
  await vm.runInNewContext(source + "\ndeleteSelectedContact()", context);
  assert.deepEqual(calls.slice(0, 3), ["block", "server-delete", "abort"]);
  assert.ok(!calls.includes("worker-delete"));
  assert.ok(calls.some(item => item.startsWith("error:")));
});


test("a local cleanup failure after server commit keeps the worker blocked", async () => {
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
  const start = app.indexOf("async function deleteSelectedContact()");
  const end = app.indexOf("\n}\n\nlet importingContact", start);
  const source = app.slice(start, end + 2);
  const calls = [];
  const context = {
    els: { peer: { value: "pairwise:" + surrogate }, confirmDeleteContact: { disabled: false } },
    state: { connecting: false, callStarted: false, peerPresent: false, outgoingCall: false, incomingCall: false },
    sharedInboxTransportActive: true,
    sharedInboxPort: {},
    isPairwiseUiPeer: () => true,
    getSupabaseClient: () => ({}),
    getPairwiseContact: async () => ({ shared_secret: "N".repeat(43) }),
    getMyInvitation: async () => "",
    fingerprintKeyMaterial: async () => "f".repeat(64),
    scrubPairwiseContactDiagnosticTraces: () => calls.push("scrub"),
    setPairwiseContactDeletionPhase: async type => { calls.push(type === "BEGIN_DELETE_PAIRWISE_CONTACT" ? "block" : "abort"); },
    deletePairwiseContactV2: async () => { calls.push("server-delete"); },
    deletePairwiseContactInWorker: async () => { calls.push("worker-delete"); throw new Error("IndexedDB unavailable"); },
    refreshContactOptions: async () => { calls.push("refresh"); },
    closeContactScreen: () => calls.push("close-screen"),
    clearError: () => calls.push("clear-error"),
    setStatus: () => calls.push("status"),
    showError: message => calls.push("error:" + message),
    closeContactDeleteScreen: () => calls.push("close-delete-screen"),
    updateCallButtons: () => calls.push("update-buttons")
  };
  await vm.runInNewContext(source + "\ndeleteSelectedContact()", context);
  assert.deepEqual(calls.slice(0, 4), ["block", "server-delete", "scrub", "worker-delete"]);
  assert.ok(!calls.includes("abort"), "a committed server deletion must not unblock local processing");
  assert.ok(calls.some(item => item.startsWith("error:Контакт удалён на сервере")));
});

test("deletion clears only the own invitation whose ID matches the pair secret", async () => {
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
  const start = app.indexOf("async function deleteSelectedContact()");
  const end = app.indexOf("\n}\n\nlet importingContact", start);
  const source = app.slice(start, end + 2);
  const ownUrl = "https://voicelink.example/#contact=matching";
  const secret = "N".repeat(43);
  const calls = [];
  const context = {
    els: { peer: { value: "pairwise:" + surrogate }, confirmDeleteContact: { disabled: false } },
    state: { connecting: false, callStarted: false, peerPresent: false, outgoingCall: false, incomingCall: false },
    sharedInboxTransportActive: true, sharedInboxPort: {},
    isPairwiseUiPeer: () => true, getSupabaseClient: () => ({}),
    getPairwiseContact: async () => ({ shared_secret: secret }),
    getMyInvitation: async () => ownUrl,
    decodePairwiseInvitationInput: () => ({ invitation_id: secret }),
    fingerprintKeyMaterial: async () => "f".repeat(64),
    scrubPairwiseContactDiagnosticTraces: () => {},
    setPairwiseContactDeletionPhase: async () => {},
    deletePairwiseContactV2: async () => {},
    deletePairwiseContactInWorker: async (...args) => { calls.push(args); },
    refreshContactOptions: async () => {},
    closeContactScreen: () => {}, clearError: () => {}, setStatus: () => {},
    showError: message => { throw new Error(message); },
    closeContactDeleteScreen: () => {}, updateCallButtons: () => {}
  };
  await vm.runInNewContext(source + "\ndeleteSelectedContact()", context);
  assert.deepEqual(calls[0], [surrogate, secret, ownUrl]);
});

test("deletion preserves an unrelated current own invitation", async () => {
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
  const start = app.indexOf("async function deleteSelectedContact()");
  const end = app.indexOf("\n}\n\nlet importingContact", start);
  const source = app.slice(start, end + 2);
  const ownUrl = "https://voicelink.example/#contact=other";
  const calls = [];
  const context = {
    els: { peer: { value: "pairwise:" + surrogate }, confirmDeleteContact: { disabled: false } },
    state: { connecting: false, callStarted: false, peerPresent: false, outgoingCall: false, incomingCall: false },
    sharedInboxTransportActive: true, sharedInboxPort: {},
    isPairwiseUiPeer: () => true, getSupabaseClient: () => ({}),
    getPairwiseContact: async () => ({ shared_secret: "N".repeat(43) }),
    getMyInvitation: async () => ownUrl,
    decodePairwiseInvitationInput: () => ({ invitation_id: "M".repeat(43) }),
    fingerprintKeyMaterial: async () => "f".repeat(64),
    scrubPairwiseContactDiagnosticTraces: () => {},
    setPairwiseContactDeletionPhase: async () => {},
    deletePairwiseContactV2: async () => {},
    deletePairwiseContactInWorker: async (...args) => { calls.push(args); },
    refreshContactOptions: async () => {},
    closeContactScreen: () => {}, clearError: () => {}, setStatus: () => {},
    showError: message => { throw new Error(message); },
    closeContactDeleteScreen: () => {}, updateCallButtons: () => {}
  };
  await vm.runInNewContext(source + "\ndeleteSelectedContact()", context);
  assert.deepEqual(calls[0], [surrogate, "N".repeat(43), null]);
});

test("deleted contact identifiers and key fingerprints are scrubbed from diagnostic buffers", async () => {
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
  const start = app.indexOf("function scrubPairwiseContactDiagnosticTraces(");
  const end = app.indexOf("\n}", start);
  assert.ok(start >= 0 && end > start, "diagnostic scrubber must exist");
  const source = app.slice(start, end + 2);
  const appLog = { textContent: "unrelated event\ncontact=0123456789abcdef\nshort=01234567\nsha256=" + "f".repeat(64) };
  const workerLog = { textContent: "other contact\nworker=0123456789ab\nkeep this" };
  const context = { els: { debugLog: appLog, swDebugLog: workerLog } };
  vm.runInNewContext(source + '\nscrubPairwiseContactDiagnosticTraces("0123456789abcdef","' + "f".repeat(64) + '")', context);
  assert.equal(appLog.textContent, "unrelated event");
  assert.equal(workerLog.textContent, "other contact\nkeep this");
});

test("SharedWorker deletion blocks in-flight invitation relinking and serializes cleanup", async () => {
  const worker = await readFile(new URL("../js/sharedworker-inbox-runtime.js", import.meta.url), "utf8");
  const processor = await readFile(new URL("../js/pairwise-sharedworker-inbox-v2.mjs", import.meta.url), "utf8");
  assert.match(worker, /const deletedPairwiseSurrogates = new Set\(\)/);
  assert.match(worker, /const deletingPairwiseSurrogates = new Set\(\)/);
  assert.match(worker, /BEGIN_DELETE_PAIRWISE_CONTACT/);
  assert.match(worker, /fingerprintKeyMaterial\(sharedSecret, "shared-secret"\)/);
  assert.match(worker, /broadcast\("PAIRWISE_CONTACT_DELETED", \{ contactSurrogate, keyFingerprint \}\)/);
  assert.match(worker, /ABORT_DELETE_PAIRWISE_CONTACT/);
  assert.match(worker, /deletedPairwiseSurrogates\.add\(contactSurrogate\)/);
  const block = worker.indexOf('deletedPairwiseSurrogates.add(contactSurrogate)');
  const drain = worker.indexOf('await pairwiseInboxProcessor.drain()', block);
  const erase = worker.indexOf('await deletePairwiseContact(contactSurrogate, sharedSecret, ownInvitationUrlToClear)', drain);
  assert.ok(block >= 0 && drain > block && erase > drain, "block, wait for Inbox drain, then erase local state");
  assert.match(worker, /deletedPairwiseSurrogates\.has\(row\.sender_surrogate\) \|\| deletingPairwiseSurrogates\.has\(row\.sender_surrogate\)/);
  assert.match(processor, /deps\.isContactBlocked\?\.\(contact\.contact_surrogate\)/);
  assert.match(processor, /if \(!deps\.isContactDeleted\?\.\(row\.sender_surrogate\)\) await deps\.persistPending\(row\)/);
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
  assert.match(app, /function scrubPairwiseContactDiagnosticTraces/);
  assert.match(app, /scrubPairwiseContactDiagnosticTraces\(message\.contactSurrogate,message\.keyFingerprint\|\|null\)/);
  const localStore = await readFile(new URL("../js/local-store.js", import.meta.url), "utf8");
  assert.match(localStore, /deletePairwiseContact\(contactSurrogate, sharedSecret = null, ownInvitationUrlToClear = null\)/);
  assert.match(localStore, /for \(const secret of invitationSecrets\) tx\.objectStore\("invitations"\)\.delete\("pairwise:" \+ secret\)/);
  assert.match(localStore, /metaStore\.delete\("my_invitation"\)/);
});

test("missing server sender-head diagnostics stay silent for deleted pairs", async () => {
  const worker = await readFile(new URL("../js/sharedworker-inbox-runtime.js", import.meta.url), "utf8");
  const skip = worker.indexOf("if (server === null) continue;");
  const mismatch = worker.indexOf("if (local !== server)");
  assert.ok(skip >= 0 && mismatch > skip, "missing server heads must be skipped before mismatch logging");
});
