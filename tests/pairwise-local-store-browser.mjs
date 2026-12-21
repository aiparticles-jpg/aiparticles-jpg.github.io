import assert from "node:assert/strict";
import { chromium } from "playwright";

const baseUrl = process.env.VOICELINK_BASE_URL || "http://127.0.0.1:4173/";
const browser = await chromium.launch({ headless: true, args: ["--ignore-certificate-errors"] });

try {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  await page.goto(new URL("tests/pairwise-local-store-harness.html", baseUrl).href);

  const result = await page.evaluate(async () => {
    const dbName = "voicelink-local";
    const legacyUserId = "11111111-1111-4111-8111-111111111111";
    const legacyInvitationId = "A".repeat(43);
    const unresolvedUserId = "33333333-3333-4333-8333-333333333333";

    const requestResult = request => new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transactionResult = tx => new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error || new Error("seed transaction aborted"));
      tx.onerror = () => reject(tx.error || new Error("seed transaction failed"));
    });

    const legacyOpen = indexedDB.open(dbName, 9);
    legacyOpen.onupgradeneeded = () => {
      const db = legacyOpen.result;
      db.createObjectStore("meta", { keyPath: "key" });
      const pairwiseContacts = db.createObjectStore("pairwise_contacts", { keyPath: "contact_surrogate" });
      pairwiseContacts.createIndex("updated_at", "updated_at");
      const pairwiseConversation = db.createObjectStore("pairwise_conversation", { keyPath: "id" });
      pairwiseConversation.createIndex("contact_surrogate", "contact_surrogate");
      pairwiseConversation.createIndex("created_at", "created_at");
      const pairwiseCalls = db.createObjectStore("pairwise_call_history", { keyPath: "id" });
      pairwiseCalls.createIndex("contact_surrogate", "contact_surrogate");
      pairwiseCalls.createIndex("created_at", "created_at");
      const pairwiseOutbox = db.createObjectStore("pairwise_outbox", { keyPath: "id" });
      pairwiseOutbox.createIndex("contact_surrogate", "contact_surrogate");
      pairwiseOutbox.createIndex("status", "status");
      db.createObjectStore("pairwise_sequence", { keyPath: "contact_surrogate" });
      db.createObjectStore("pairwise_transport_sequence", { keyPath: "contact_surrogate" });
      const pairwiseInboxPending = db.createObjectStore("pairwise_inbox_pending", { keyPath: "id" });
      pairwiseInboxPending.createIndex("contact_surrogate", "contact_surrogate");
      const pairwiseQuarantine = db.createObjectStore("pairwise_quarantine", { keyPath: "id" });
      pairwiseQuarantine.createIndex("contact_surrogate", "contact_surrogate");
      pairwiseQuarantine.createIndex("recipient_seq", "recipient_seq");
      const pairwisePendingCancel = db.createObjectStore("pairwise_pending_call_cancel", { keyPath: "id" });
      pairwisePendingCancel.createIndex("contact_surrogate", "contact_surrogate");
      pairwisePendingCancel.createIndex("valid_until", "valid_until");
      db.createObjectStore("pairwise_meta", { keyPath: "key" });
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
    const localUserId = "22222222-2222-4222-8222-222222222222";
    const seedTx = legacyDb.transaction(["contacts", "conversation", "history", "meta", "supabase_outbox", "supabase_inbox_quarantine", "pairwise_quarantine", "pairwise_outbox", "pairwise_sequence", "pairwise_transport_sequence", "pairwise_inbox_pending", "pairwise_meta"], "readwrite");
    seedTx.objectStore("contacts").put({
      user_id: legacyUserId,
      invitation_id: legacyInvitationId,
      name: "Legacy contact"
    });
    seedTx.objectStore("contacts").put({
      user_id: unresolvedUserId,
      invitation_id: "B".repeat(43),
      name: "Unresolved contact"
    });
    seedTx.objectStore("conversation").put({
      id: "unresolved-event-1",
      contact_user_id: unresolvedUserId,
      type: "text",
      direction: "incoming",
      text: "keep until server mapping exists",
      created_at: new Date().toISOString()
    });
    seedTx.objectStore("conversation").put({
      id: "legacy-event-1",
      contact_user_id: legacyUserId,
      type: "text",
      direction: "incoming",
      text: "preserve me",
      created_at: new Date().toISOString()
    });
    seedTx.objectStore("history").put({
      id: "legacy-call-1", contact_user_id: legacyUserId,
      contact_name: "Legacy contact", outcome: "incoming", created_at: new Date().toISOString()
    });
    seedTx.objectStore("meta").put({
      key: "supabase_sequence:" + legacyUserId, outgoing: "12", incoming: "9"
    });
    seedTx.objectStore("meta").put({
      key: "supabase_inbox_cursor:" + localUserId, recipient_seq: "77"
    });
    seedTx.objectStore("meta").put({
      key: "supabase_pending_call_cancel:" + localUserId + ":" + legacyUserId + ":sid-1",
      value: { user_id: localUserId, peer_id: legacyUserId, sid: "sid-1",
        expires_at: Date.now() + 30000, received_at: Date.now(), valid_until: Date.now() + 60000, kind: "cancel" }
    });
    seedTx.objectStore("supabase_outbox").put({
      id: legacyUserId + ":13", peer_id: legacyUserId, sequence: "13",
      type: "text", body: { text: "re-encrypt me" }, status: "preparing", created_at: Date.now()
    });
    seedTx.objectStore("supabase_inbox_quarantine").put({
      id: localUserId + ":4", recipient_id: localUserId, sender_id: legacyUserId,
      recipient_seq: "4", record: { sender_id: legacyUserId, recipient_id: localUserId,
        recipient_seq: "4", payload: { v: 1, data: "ciphertext" } },
      reason: "test", key_fingerprints: [], first_seen_at: Date.now(), updated_at: Date.now(), attempts: 1
    });
    seedTx.objectStore("pairwise_quarantine").put({
      id: "a".repeat(64) + ":4", contact_surrogate: "a".repeat(64), recipient_seq: "4",
      payload: { v: 2, data: "old-test-row" }, reason: "old-test", first_seen_at: Date.now(),
      updated_at: Date.now(), attempts: 1
    });
    seedTx.objectStore("pairwise_transport_sequence").put({
      contact_surrogate: "b".repeat(64), outgoing_sender_seq: "12345", incoming_sender_seq: "54321"
    });
    seedTx.objectStore("pairwise_sequence").put({
      contact_surrogate: "d".repeat(64), outgoing: "12", incoming: "9", updated_at: Date.now()
    });
    seedTx.objectStore("pairwise_inbox_pending").put({
      id: "4", contact_surrogate: "b".repeat(64), sender_seq: "54321", inbox_seq: "4",
      transport_accepted: true, payload: { v: 2, data: "old-encrypted-pending" }
    });
    seedTx.objectStore("pairwise_meta").put({
      key: "pairwise_v3_inbox_cursor", inbox_seq: "999"
    });
    seedTx.objectStore("pairwise_outbox").put({
      id: "b".repeat(64) + ":1", contact_surrogate: "b".repeat(64), sequence: "1",
      sender_seq: "12345", payload: { v: 2, data: "old-envelope" },
      body: { text: "re-encrypt from local body" }, type: "text", status: "pending"
    });
    seedTx.objectStore("pairwise_outbox").put({
      id: "b".repeat(64) + ":2", contact_surrogate: "b".repeat(64), sequence: "2",
      sender_seq: "12346", payload: { v: 2, data: "old-envelope-no-body" },
      type: "text", status: "pending"
    });
    await transactionResult(seedTx);
    legacyDb.close();

    const store = await import("/js/local-store.js?pairwise-v8-test=1");
    const migrationSurrogate = "d".repeat(64);
    const cutoverSurrogate = "b".repeat(64);
    const internalStateAtUpgrade = await store.getPairwiseSequenceState(migrationSurrogate);
    const localCursorAfterCutover = await store.getPairwiseInboxCursor();
    const localTransportAfterCutover = await store.getPairwiseTransportSequenceState(cutoverSurrogate);
    const pendingAfterCutover = await store.listPairwiseInboxPending(cutoverSurrogate);
    const outboxAfterCutover = await store.listPairwiseOutboxMessages(cutoverSurrogate);
    const reencryptableOutboxReset = outboxAfterCutover.some(item =>
      item.id === cutoverSurrogate + ":1" && item.status === "preparing" &&
      item.body?.text === "re-encrypt from local body" && item.sender_seq === undefined && item.payload === undefined
    );
    const blockedOutboxReset = outboxAfterCutover.some(item =>
      item.id === cutoverSurrogate + ":2" && item.status === "legacy_requires_reencrypt" &&
      item.sender_seq === undefined && item.payload === undefined
    );
    const migrationContext = "e".repeat(64);
    const migration = await store.migrateLegacyDataToPairwise({
      localUserId,
      mappings: [{ legacy_user_id: legacyUserId, is_linked: true,
        contact_surrogate: migrationSurrogate, conversation_context: migrationContext,
        local_is_canonical_a: true },
        { legacy_user_id: unresolvedUserId, is_linked: false }]
    });
    const migrationRepeat = await store.migrateLegacyDataToPairwise({
      localUserId,
      mappings: [{ legacy_user_id: legacyUserId, is_linked: true,
        contact_surrogate: migrationSurrogate, conversation_context: migrationContext,
        local_is_canonical_a: true },
        { legacy_user_id: unresolvedUserId, is_linked: false }]
    });
    // Simulate active v2 progress after migration, then replay the legacy migration.
    await store.allocatePairwiseOutgoingSequence(migrationSurrogate);
    await store.allocatePairwiseOutgoingSequence(migrationSurrogate);
    await store.allocatePairwiseOutgoingSequence(migrationSurrogate);
    await store.advancePairwiseIncomingSequence(migrationSurrogate, "10");
    await store.setPairwiseInboxCursor("99");
    await store.updatePairwiseConversationDeliveryStatus(migrationSurrogate, "legacy-event-1", "delivered");
    const migrationInnerStateAfterCutover = await store.getPairwiseSequenceState(migrationSurrogate);
    const migrationAfterV2Progress = await store.migrateLegacyDataToPairwise({
      localUserId,
      mappings: [{ legacy_user_id: legacyUserId, is_linked: true,
        contact_surrogate: migrationSurrogate, conversation_context: migrationContext,
        local_is_canonical_a: true },
        { legacy_user_id: unresolvedUserId, is_linked: false }]
    });
    const surrogate = "a".repeat(64);
    const contextId = "b".repeat(64);
    const permission = "v1." + "A".repeat(16) + "." + "B".repeat(24);

    const saved = await store.savePairwiseContact({
      contact_surrogate: surrogate,
      display_name: "Damir",
      shared_secret: "F".repeat(43)
    });
    await store.savePairwisePushPermission(surrogate, permission);
    const updated = await store.savePairwiseContact({
      contact_surrogate: surrogate,
      display_name: "Damir updated"
    });
    const activityTimestamp = "2026-12-19T12:34:56.000Z";
    const activityUpdated = await store.touchPairwiseContactActivity(surrogate, activityTimestamp);
    const renamedAfterActivity = await store.savePairwiseContact({
      contact_surrogate: surrogate, display_name: "Damir renamed"
    });
    const loaded = await store.getPairwiseContact(surrogate);
    const list = await store.listPairwiseContacts();
    const event = await store.addPairwiseConversationEvent({
      id: "pairwise-event-1", contact_surrogate: surrogate,
      type: "text", direction: "outgoing", text: "pairwise local event",
      created_at: new Date().toISOString(), delivery_status: "sending"
    });
    const deliveryUpdated = await store.updatePairwiseConversationDeliveryStatus(
      surrogate, event.id, "delivered"
    );
    const pairwiseEvents = await store.listPairwiseConversationEvents(surrogate);
    await store.addPairwiseCallHistoryEntry({
      id: "pairwise-call-1", contact_surrogate: surrogate,
      contact_name: "Damir", outcome: "outgoing", created_at: new Date().toISOString()
    });
    const pairwiseHistory = await store.listPairwiseCallHistory();

    const queued = await store.enqueuePairwiseOutboxMessage(
      surrogate, "text", { text: "encrypted after reservation" }, "dedupe-1"
    );
    const queuedSenderSeqValid = /^(0|[1-9][0-9]*)$/.test(queued.sender_seq) &&
      BigInt(queued.sender_seq) <= 16777215n;
    const pendingInboxId = await store.persistPairwiseInboxPending({
      message_id: "pending-zero", inbox_seq: "0", sender_surrogate: surrogate,
      sender_seq: "0", created_at: new Date().toISOString(),
      payload: { v: 2, data: "B".repeat(40) }
    });
    const pendingTransportStatus = await store.acceptPairwiseInboxTransportRow(surrogate, "0", "0");
    const pendingInboxRows = await store.listPairwiseInboxPending(surrogate);
    const pendingRawEncrypted = pendingInboxRows.length === 1 && pendingInboxRows[0].payload?.data === "B".repeat(40) && pendingInboxRows[0].message === undefined;
    const pendingInboxDeleted = await store.deletePairwiseInboxPending("0");
    const transportState = await store.getPairwiseTransportSequenceState(surrogate);
    const encryptedOutbox = await store.savePairwiseOutboxEnvelope(
      queued.id, { v: 2, data: "A".repeat(40) }
    );
    const outboxRows = await store.listPairwiseOutboxMessages(surrogate);
    const nextOutgoing = await store.allocatePairwiseOutgoingSequence(surrogate);
    const gapHandled = await store.advancePairwiseIncomingSequence(surrogate, "2");
    const contiguousHandled = await store.advancePairwiseIncomingSequence(surrogate, "1");
    const sequenceState = await store.getPairwiseSequenceState(surrogate);
    const inboxCursor = await store.getPairwiseInboxCursor();
    let cursorBackwardsRejected = false;
    try { await store.setPairwiseInboxCursor("98"); } catch { cursorBackwardsRejected = true; }

    const quarantineId = await store.savePairwiseInboxQuarantine({
      contactSurrogate: surrogate, inboxSeq: "9",
      payload: { v: 2, data: "B".repeat(40) }, reason: "test"
    });
    const quarantineRows = await store.listPairwiseInboxQuarantine(surrogate);
    const oldQuarantineSequenceMigrated = quarantineRows.some(item =>
      item.inbox_seq === "4" && !Object.hasOwn(item, "recipient_seq")
    );
    const quarantineDeleted = await store.deletePairwiseInboxQuarantine(surrogate, "9");
    const cancelId = await store.savePairwisePendingCallCancel({
      contactSurrogate: surrogate, sid: "pairwise-sid-1",
      expiresAt: Date.now() + 30000, receivedAt: Date.now(), kind: "cancel"
    });
    const pendingCancel = await store.getPairwisePendingCallCancel(surrogate, "pairwise-sid-1");
    const cancelDeleted = await store.deletePairwisePendingCallCancel(surrogate, "pairwise-sid-1");
    const outboxDeleted = await store.deletePairwiseOutboxMessage(queued.id);

    const pairwiseClient = await import("/js/pairwise-inbox-client-v2.mjs?pairwise-outbox-v2-test=1");
    const sendContact = {
      contact_surrogate: surrogate, conversation_context: contextId,
      local_is_canonical_a: true, shared_secret: "F".repeat(43)
    };
    const rpcCalls = [];
    let failFirstSend = true;
    const mockSupabase = {
      async rpc(name, args) {
        rpcCalls.push({ name, args });
        if (failFirstSend) {
          failFirstSend = false;
          return { data: null, error: new Error("temporary network failure") };
        }
        return { data: [{ message_id: "pairwise-server-1", inbox_seq: "101",
          created_at: new Date().toISOString() }], error: null };
      }
    };
    let firstSendFailed = false;
    try {
      await pairwiseClient.queueAndSubmitPairwiseMessageV2(
        mockSupabase, sendContact, "text", { text: "retry safely", message_id: "pairwise-outgoing-message-1" }, "pairwise-retry-1"
      );
    } catch { firstSendFailed = true; }
    const pendingAfterNetworkFailure = await store.listPairwiseOutboxMessages(surrogate);
    const outgoingEventBeforeRetry = await store.listPairwiseConversationEvents(surrogate);
    const retryResults = await pairwiseClient.retryPairwiseOutboxMessagesV2(mockSupabase, sendContact);
    const outboxAfterRetry = await store.listPairwiseOutboxMessages(surrogate);
    const outgoingPairwiseEvents = await store.listPairwiseConversationEvents(surrogate);
    const migratedPairwiseContact = await store.getPairwiseContact(migrationSurrogate);
    const migratedOutboxBeforeRetry = await store.listPairwiseOutboxMessages(migrationSurrogate);
    const migratedV2OutboxPreserved = migratedOutboxBeforeRetry.some(item =>
      item.id === migrationSurrogate + ":13" && item.status === "legacy_requires_reencrypt" &&
      item.body?.text === "re-encrypt me" && !Object.hasOwn(item, "sender_seq")
    );
    let legacyOutboxRpcCalls = 0;
    const migratedOutboxRetry = await pairwiseClient.retryPairwiseOutboxMessagesV2({
      async rpc(name, args) {
        legacyOutboxRpcCalls++;
        return { data: [{ message_id: "migrated-v2-ack", inbox_seq: "102",
          created_at: new Date().toISOString() }], error: null };
      }
    }, migratedPairwiseContact);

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
    const v10StoresExist = ["pairwise_conversation","pairwise_call_history","pairwise_outbox","pairwise_sequence","pairwise_transport_sequence","pairwise_inbox_pending","pairwise_quarantine","pairwise_pending_call_cancel","pairwise_meta"].every(name => db.objectStoreNames.contains(name));
    const readTx = db.transaction(["contacts", "conversation", "pairwise_contacts", "pairwise_conversation", "pairwise_call_history", "pairwise_outbox", "pairwise_sequence", "pairwise_transport_sequence", "pairwise_inbox_pending", "pairwise_quarantine", "pairwise_pending_call_cancel", "pairwise_meta"], "readonly");
    const readDone = transactionResult(readTx);
    const legacyContact = await requestResult(readTx.objectStore("contacts").get(legacyUserId));
    const legacyEvent = await requestResult(readTx.objectStore("conversation").get("legacy-event-1"));
    const unresolvedEvent = await requestResult(readTx.objectStore("conversation").get("unresolved-event-1"));
    const pairwiseEventCount = await requestResult(readTx.objectStore("pairwise_conversation").count());
    const migratedContact = await requestResult(readTx.objectStore("pairwise_contacts").get(migrationSurrogate));
    const pairwiseEvent = await requestResult(readTx.objectStore("pairwise_conversation").get("legacy-event-1"));
    const pairwiseCall = await requestResult(readTx.objectStore("pairwise_call_history").get("legacy-call-1"));
    const pairwiseOutbox = await requestResult(readTx.objectStore("pairwise_outbox").get(migrationSurrogate + ":13"));
    const pairwiseSequence = await requestResult(readTx.objectStore("pairwise_sequence").get(migrationSurrogate));
    const pairwiseQuarantine = await requestResult(readTx.objectStore("pairwise_quarantine").get(migrationSurrogate + ":4"));
    const pairwiseCancel = await requestResult(readTx.objectStore("pairwise_pending_call_cancel").get(migrationSurrogate + ":sid-1"));
    const pairwiseCursor = await requestResult(readTx.objectStore("pairwise_meta").get("pairwise_v3_inbox_cursor"));
    await readDone;
    db.close();

    const deleted = await store.deletePairwiseContact(surrogate);
    const transportStateAfterDelete = await store.getPairwiseTransportSequenceState(surrogate);
    const afterDelete = await store.getPairwiseContact(surrogate);
    const legacyContactAfterDelete = await store.getContact(legacyUserId);
    const cleanupDb = await requestResult(indexedDB.open(dbName));
    const cleanupTx = cleanupDb.transaction(["pairwise_conversation", "pairwise_call_history", "pairwise_outbox", "pairwise_inbox_pending", "pairwise_quarantine", "pairwise_pending_call_cancel", "pairwise_sequence", "pairwise_transport_sequence", "pairwise_meta"], "readonly");
    const cleanupDone = transactionResult(cleanupTx);
    const cleanupCounts = await Promise.all(["pairwise_conversation", "pairwise_call_history", "pairwise_outbox", "pairwise_inbox_pending", "pairwise_quarantine", "pairwise_pending_call_cancel"].map(name => requestResult(cleanupTx.objectStore(name).index("contact_surrogate").count(IDBKeyRange.only(surrogate)))));
    cleanupCounts.push(await requestResult(cleanupTx.objectStore("pairwise_sequence").get(surrogate)) ? 1 : 0);
    cleanupCounts.push(await requestResult(cleanupTx.objectStore("pairwise_transport_sequence").get(surrogate)) ? 1 : 0);
    cleanupCounts.push(await requestResult(cleanupTx.objectStore("pairwise_meta").get("call_state:" + surrogate)) ? 1 : 0);
    await cleanupDone;
    cleanupDb.close();

    return {
      dbVersion,
      pairwiseStoreExists,
      v10StoresExist,
      migration,
      migrationRepeat,
      migrationAfterV2Progress,
      pairwiseEventCount,
      migratedSharedSecretPreserved: migratedContact?.shared_secret === legacyInvitationId && migratedContact?.local_is_canonical_a === true,
      unresolvedLegacyPreserved: unresolvedEvent?.text === "keep until server mapping exists",
      pairwiseEventMapped: pairwiseEvent?.contact_surrogate === migrationSurrogate && !Object.hasOwn(pairwiseEvent, "contact_user_id"),
      pairwiseCallMapped: pairwiseCall?.contact_surrogate === migrationSurrogate && !Object.hasOwn(pairwiseCall, "contact_user_id"),
      outboxMappedForReencrypt: migratedV2OutboxPreserved || (pairwiseOutbox?.contact_surrogate === migrationSurrogate && pairwiseOutbox.status === "pending" && pairwiseOutbox.payload?.data === "preserve-v2-ciphertext" && !Object.hasOwn(pairwiseOutbox, "peer_id")),
      sequenceMapped: pairwiseSequence?.outgoing === "15" && pairwiseSequence?.incoming === "10",
      quarantineMapped: pairwiseQuarantine?.contact_surrogate === migrationSurrogate && !Object.hasOwn(pairwiseQuarantine.record, "sender_id") && !Object.hasOwn(pairwiseQuarantine.record, "recipient_id"),
      pendingCancelMapped: pairwiseCancel?.contact_surrogate === migrationSurrogate && !Object.hasOwn(pairwiseCancel, "peer_id") && !Object.hasOwn(pairwiseCancel, "user_id"),
      inboxCursorPreserved: pairwiseCursor?.inbox_seq === "99",
      legacyContactPreserved: legacyContact?.name === "Legacy contact",
      legacyConversationPreserved: legacyEvent?.text === "preserve me",
      surrogateStored: saved.contact_surrogate === surrogate,
      pairwiseActivityPersisted: activityUpdated?.last_interaction_at === activityTimestamp && renamedAfterActivity.last_interaction_at === activityTimestamp && loaded.last_interaction_at === activityTimestamp,
      permissionPreservedAcrossUpdate: updated.permission_ciphertext === permission && loaded.permission_ciphertext === permission,
      sharedSecretPreservedAcrossUpdate: updated.shared_secret === "F".repeat(43) && loaded.shared_secret === "F".repeat(43),
      pairwiseEventPersisted: pairwiseEvents.length === 1 && pairwiseEvents[0].delivery_status === "delivered" && deliveryUpdated,
      pairwiseCallHistoryPersisted: pairwiseHistory.some(item => item.id === "pairwise-call-1"),
      pairwiseOutboxPersisted: encryptedOutbox.status === "pending" && encryptedOutbox.payload.v === 2 && outboxRows.length === 1 && outboxRows[0].status === "pending" && outboxDeleted,
      localCutoverReset: localCursorAfterCutover === "-1" &&
        localTransportAfterCutover.outgoing_sender_seq === null &&
        localTransportAfterCutover.incoming_sender_seq === null && pendingAfterCutover.length === 0,
      oldOutboxCutoverReset: reencryptableOutboxReset && blockedOutboxReset,
      internalSequencePreservedAtUpgrade: internalStateAtUpgrade.outgoing === "12" &&
        internalStateAtUpgrade.incoming === "9",
      internalSequencePreserved: migrationInnerStateAfterCutover.outgoing === "15" &&
        migrationInnerStateAfterCutover.incoming === "10",
      oldQuarantineSequenceMigrated,
      pairwiseTransportPersisted: queuedSenderSeqValid && queued.sender_seq === transportState.outgoing_sender_seq &&
        pendingInboxId === "0" && pendingTransportStatus === "accepted" && pendingInboxRows.length === 1 &&
        pendingInboxRows[0].transport_accepted === true && pendingInboxDeleted && transportState.incoming_sender_seq === "0",
      pairwiseOutboxRetryStable: firstSendFailed && pendingAfterNetworkFailure.length === 1 &&
        pendingAfterNetworkFailure[0].status === "pending" && pendingAfterNetworkFailure[0].payload.v === 2 &&
        !Object.hasOwn(pendingAfterNetworkFailure[0], "body") && retryResults[0]?.status === "sent" &&
        rpcCalls.length === 2 && rpcCalls[0].args.p_sender_seq === pendingAfterNetworkFailure[0].sender_seq &&
        rpcCalls[0].args.p_sender_seq === rpcCalls[1].args.p_sender_seq &&
        JSON.stringify(rpcCalls[0].args.p_payload) === JSON.stringify(rpcCalls[1].args.p_payload) &&
        outgoingEventBeforeRetry.some(item => item.id === "pairwise-outgoing-message-1" && item.delivery_status === "sending") &&
        outboxAfterRetry.length === 0 && outgoingPairwiseEvents.some(item => item.id === "pairwise-outgoing-message-1" && item.text === "retry safely" && item.delivery_status === "sent"),
      migratedV2OutboxPreserved: migratedV2OutboxPreserved &&
        migratedOutboxRetry.some(item => item.id === migrationSurrogate + ":13" && item.status === "blocked" && item.reason === "legacy_requires_reencrypt") &&
        legacyOutboxRpcCalls === 0,
      pairwiseSequenceCorrect: nextOutgoing === "2" && gapHandled === false && contiguousHandled === true && sequenceState.outgoing === "2" && sequenceState.incoming === "2",
      pairwiseCursorCorrect: inboxCursor === "99" && cursorBackwardsRejected,
      pairwiseQuarantinePersisted: quarantineId === surrogate + ":9" && quarantineRows.length === 2 && quarantineDeleted,
      pairwiseCallCancelPersisted: cancelId === surrogate + ":pairwise-sid-1" && pendingCancel?.sid === "pairwise-sid-1" && cancelDeleted,
      listCount: list.length,
      noRawPeerIdInPairwiseRecord: !Object.hasOwn(loaded, "user_id") && !Object.hasOwn(loaded, "peer_id"),
      rawIdRejected,
      deleted,
      deletedRecordAbsent: afterDelete === null,
      pairwiseRelatedDataDeleted: cleanupCounts.every(count => count === 0),
      pairwiseTransportDeleted: transportStateAfterDelete.outgoing_sender_seq === null && transportStateAfterDelete.incoming_sender_seq === null,
      legacyContactUnaffected: legacyContactAfterDelete?.name === "Legacy contact"
    };
  });

  assert.deepEqual(result, {
    dbVersion: 10,
    pairwiseStoreExists: true,
    v10StoresExist: true,
    migration: { linked_contacts: 1, unresolved_contacts: 1, conversations: 1, call_history: 1, outbox_requiring_reencrypt: 1, quarantined: 1, pending_call_cancels: 1, skipped_unmapped_records: 1 },
    migrationRepeat: { linked_contacts: 1, unresolved_contacts: 1, conversations: 0, call_history: 0, outbox_requiring_reencrypt: 0, quarantined: 0, pending_call_cancels: 0, skipped_unmapped_records: 1 },
    migrationAfterV2Progress: { linked_contacts: 1, unresolved_contacts: 1, conversations: 0, call_history: 0, outbox_requiring_reencrypt: 0, quarantined: 0, pending_call_cancels: 0, skipped_unmapped_records: 1 },
    pairwiseEventCount: 3,
    migratedSharedSecretPreserved: true,
    unresolvedLegacyPreserved: true,
    pairwiseEventMapped: true,
    pairwiseCallMapped: true,
    outboxMappedForReencrypt: true,
    sequenceMapped: true,
    quarantineMapped: true,
    pendingCancelMapped: true,
    inboxCursorPreserved: true,
    legacyContactPreserved: true,
    legacyConversationPreserved: true,
    surrogateStored: true,
    pairwiseActivityPersisted: true,
    permissionPreservedAcrossUpdate: true,
    sharedSecretPreservedAcrossUpdate: true,
    pairwiseEventPersisted: true,
    pairwiseCallHistoryPersisted: true,
    pairwiseOutboxPersisted: true,
    localCutoverReset: true,
    oldOutboxCutoverReset: true,
    internalSequencePreservedAtUpgrade: true,
    internalSequencePreserved: true,
    oldQuarantineSequenceMigrated: true,
    pairwiseTransportPersisted: true,
    pairwiseOutboxRetryStable: true,
    migratedV2OutboxPreserved: true,
    pairwiseSequenceCorrect: true,
    pairwiseCursorCorrect: true,
    pairwiseQuarantinePersisted: true,
    pairwiseCallCancelPersisted: true,
    listCount: 2,
    noRawPeerIdInPairwiseRecord: true,
    rawIdRejected: true,
    deleted: true,
    deletedRecordAbsent: true,
    pairwiseRelatedDataDeleted: true,
    pairwiseTransportDeleted: true,
    legacyContactUnaffected: true
  });

  console.log("pairwise IndexedDB v9-to-v10 additive migration, per-contact transport sequence and durable Inbox queue tests passed");
  await context.close();
} finally {
  await browser.close();
}
