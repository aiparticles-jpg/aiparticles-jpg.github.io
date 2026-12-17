import assert from "node:assert/strict";
import { chromium } from "playwright";

const baseUrl = process.env.VOICELINK_BASE_URL || "https://127.0.0.1:4173/";
const browser = await chromium.launch({ headless: true, args: ["--ignore-certificate-errors"] });

try {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  await page.goto(new URL("tests/pairwise-local-store-harness.html", baseUrl).href);

  const result = await page.evaluate(async () => {
    const dbName = "voicelink-local";
    const legacyUserId = "11111111-1111-4111-8111-111111111111";
    const legacyInvitationId = "A".repeat(43);

    const requestResult = request => new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transactionResult = tx => new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error || new Error("seed transaction aborted"));
      tx.onerror = () => reject(tx.error || new Error("seed transaction failed"));
    });

    const legacyOpen = indexedDB.open(dbName, 6);
    legacyOpen.onupgradeneeded = () => {
      const db = legacyOpen.result;
      db.createObjectStore("meta", { keyPath: "key" });
      db.createObjectStore("contacts", { keyPath: "user_id" });
      const history = db.createObjectStore("history", { keyPath: "id" });
      history.createIndex("created_at", "created_at");
      db.createObjectStore("invitations", { keyPath: "id" });
      const conversation = db.createObjectStore("conversation", { keyPath: "id" });
      conversation.createIndex("contact_user_id", "contact_user_id");
      const outbox = db.createObjectStore("supabase_outbox", { keyPath: "id" });
      outbox.createIndex("peer_id", "peer_id");
      const quarantine = db.createObjectStore("supabase_inbox_quarantine", { keyPath: "id" });
      quarantine.createIndex("sender_id", "sender_id");
      quarantine.createIndex("recipient_id", "recipient_id");
    };
    const legacyDb = await requestResult(legacyOpen);
    const seedTx = legacyDb.transaction(["contacts", "conversation"], "readwrite");
    seedTx.objectStore("contacts").put({
      user_id: legacyUserId,
      invitation_id: legacyInvitationId,
      name: "Legacy contact"
    });
    seedTx.objectStore("conversation").put({
      id: "legacy-event-1",
      contact_user_id: legacyUserId,
      type: "text",
      direction: "incoming",
      text: "preserve me",
      created_at: new Date().toISOString()
    });
    await transactionResult(seedTx);
    legacyDb.close();

    const store = await import("/js/local-store.js?pairwise-v7-test=1");
    const surrogate = "a".repeat(64);
    const contextId = "b".repeat(64);
    const permission = "v1." + "A".repeat(16) + "." + "B".repeat(24);

    const saved = await store.savePairwiseContact({
      contact_surrogate: surrogate,
      conversation_context: contextId,
      display_name: "Damir"
    });
    await store.savePairwisePushPermission(surrogate, permission);
    const updated = await store.savePairwiseContact({
      contact_surrogate: surrogate,
      conversation_context: contextId,
      display_name: "Damir updated"
    });
    const loaded = await store.getPairwiseContact(surrogate);
    const list = await store.listPairwiseContacts();

    let rawIdRejected = false;
    try {
      await store.savePairwiseContact({
        contact_surrogate: "c".repeat(64),
        conversation_context: contextId,
        peer_id: legacyUserId
      });
    } catch {
      rawIdRejected = true;
    }

    const db = await requestResult(indexedDB.open(dbName));
    const dbVersion = db.version;
    const pairwiseStoreExists = db.objectStoreNames.contains("pairwise_contacts");
    const readTx = db.transaction(["contacts", "conversation"], "readonly");
    const readDone = transactionResult(readTx);
    const legacyContact = await requestResult(readTx.objectStore("contacts").get(legacyUserId));
    const legacyEvent = await requestResult(readTx.objectStore("conversation").get("legacy-event-1"));
    await readDone;
    db.close();

    const deleted = await store.deletePairwiseContact(surrogate);
    const afterDelete = await store.getPairwiseContact(surrogate);
    const legacyContactAfterDelete = await store.getContact(legacyUserId);

    return {
      dbVersion,
      pairwiseStoreExists,
      legacyContactPreserved: legacyContact?.name === "Legacy contact",
      legacyConversationPreserved: legacyEvent?.text === "preserve me",
      surrogateStored: saved.contact_surrogate === surrogate,
      permissionPreservedAcrossUpdate: updated.permission_ciphertext === permission && loaded.permission_ciphertext === permission,
      listCount: list.length,
      noRawPeerIdInPairwiseRecord: !Object.hasOwn(loaded, "user_id") && !Object.hasOwn(loaded, "peer_id"),
      rawIdRejected,
      deleted,
      deletedRecordAbsent: afterDelete === null,
      legacyContactUnaffected: legacyContactAfterDelete?.name === "Legacy contact"
    };
  });

  assert.deepEqual(result, {
    dbVersion: 7,
    pairwiseStoreExists: true,
    legacyContactPreserved: true,
    legacyConversationPreserved: true,
    surrogateStored: true,
    permissionPreservedAcrossUpdate: true,
    listCount: 1,
    noRawPeerIdInPairwiseRecord: true,
    rawIdRejected: true,
    deleted: true,
    deletedRecordAbsent: true,
    legacyContactUnaffected: true
  });

  console.log("pairwise IndexedDB v6-to-v7 migration and isolation tests passed");
  await context.close();
} finally {
  await browser.close();
}
