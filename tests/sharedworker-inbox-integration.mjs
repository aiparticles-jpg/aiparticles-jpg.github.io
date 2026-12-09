import assert from "node:assert/strict";
import { chromium } from "playwright";
import { readFile, writeFile, rm, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";

const baseURL = process.env.VOICELINK_BASE_URL || "http://127.0.0.1:4173/";
const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const runtimeSource = await readFile(new URL("../js/sharedworker-inbox-runtime.js", import.meta.url), "utf8");
const sdkImport = 'import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm";';
if (!runtimeSource.includes(sdkImport)) throw new Error("SharedWorker Supabase SDK import marker not found");
let testWorkerSource = runtimeSource.replace(/from "\.\//g, 'from "../js/');
testWorkerSource = testWorkerSource.replace(
  sdkImport,
  'import { createClient } from "./sharedworker-supabase-client-mock.mjs";'
);
const fetchMock = `
const __nativeFetch = globalThis.fetch.bind(globalThis);
async function __readInboxFixtureRows() {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open("voicelink-local", 6);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onupgradeneeded = () => reject(new Error("Test fixture DB unexpectedly required an upgrade."));
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("meta", "readonly");
      const request = tx.objectStore("meta").get("ci_sharedworker_inbox_rows");
      request.onsuccess = () => resolve(Array.isArray(request.result?.rows) ? request.result.rows : []);
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}
globalThis.fetch = async (input, init = {}) => {
  const requestUrl = input instanceof Request ? input.url : input instanceof URL ? input.href : String(input);
  const url = new URL(requestUrl, self.location.href);
  if (url.origin === "https://lcmccpecmtnqknthtijl.supabase.co" && url.pathname === "/rest/v1/messages") {
    const recipientFilter = String(url.searchParams.get("recipient_id") || "");
    const recipient = recipientFilter.startsWith("eq.") ? recipientFilter.slice(3) : recipientFilter;
    const sequenceFilter = String(url.searchParams.get("recipient_seq") || "gt.0");
    const after = sequenceFilter.startsWith("gt.") ? sequenceFilter.slice(3) : sequenceFilter;
    const rows = (await __readInboxFixtureRows()).filter(row =>
      row.recipient_id === recipient && BigInt(String(row.recipient_seq)) > BigInt(after)
    ).sort((a, b) => BigInt(a.recipient_seq) < BigInt(b.recipient_seq) ? -1 : 1);
    return new Response(JSON.stringify(rows), { status: 200, headers: { "content-type": "application/json" } });
  }
  return __nativeFetch(input, init);
};
`;
const insertionPoint = testWorkerSource.indexOf("const INSTANCE_ID");
if (insertionPoint < 0) throw new Error("SharedWorker runtime insertion point not found");
testWorkerSource = testWorkerSource.slice(0, insertionPoint) + fetchMock + "\n" + testWorkerSource.slice(insertionPoint);
const generatedWorkerPath = path.join(testDirectory, "sharedworker-inbox-runtime.test-worker.generated.mjs");
await writeFile(generatedWorkerPath, testWorkerSource, "utf8");
const userDataDir = await mkdtemp(path.join(tmpdir(), "voicelink-sharedworker-ci-"));
let context;
try {
  context = await chromium.launchPersistentContext(userDataDir, { headless: true, serviceWorkers: "block" });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.stack || error.message));
  await page.goto(new URL("tests/sharedworker-inbox-harness.html", baseURL).href, { waitUntil: "load" });
  await page.waitForFunction(() => window.__harnessReady === true);
  await page.evaluate(() => { window.__harness.connectTab(); });
  await page.waitForFunction(() => window.__harness.getTabState()[0]?.connected === true);
  await page.waitForFunction(() => window.__harness.events.some(event =>
    event.type === "SESSION_UPDATE_RESULT" && event.ok === true && event.queued === true
  ), { timeout: 10000 });
  await page.evaluate(() => window.__harness.updateSession(0));
  await page.waitForFunction(() => window.__harness.events.some(event => event.type === "SESSION_UPDATE_RESULT" && event.ok === true), { timeout: 10000 });

  await page.evaluate(() => window.__harness.recover(0));
  await page.waitForFunction(() => window.__harness.events.some(event => event.type === "PROCESS_INBOX_RECORD" && event.tab === 0), { timeout: 30000 }).catch(async error => {
    const events = await page.evaluate(() => window.__harness.events);
    throw new Error(error.message + "\\nWorker events: " + JSON.stringify(events));
  });

  const beforeFailoverAck = await page.evaluate(() => window.__harness.readState());
  assert.equal(beforeFailoverAck.cursor, "0", "Recipient cursor advanced before page ACK");
  assert.equal(beforeFailoverAck.senderSequence, "0", "Sender sequence advanced before page ACK");
  assert.equal(beforeFailoverAck.deliveryStatus, "delivered", "Worker did not persist the authenticated delivery receipt");

  await page.evaluate(() => { window.__harness.connectTab(); });
  await page.waitForFunction(() => window.__harness.getTabState()[1]?.connected === true);
  await page.evaluate(() => window.__harness.close(0));
  await page.waitForFunction(
    () => window.__harness.events.some(event => event.type === "RECOVERY_DONE"),
    { timeout: 15000 }
  );
  await page.evaluate(() => window.__harness.recover(1));
  await page.waitForFunction(
    () => window.__harness.events.some(event => event.type === "PROCESS_INBOX_RECORD" && event.tab === 1),
    { timeout: 30000 }
  ).catch(async error => {
    const events = await page.evaluate(() => window.__harness.events);
    const tabs = await page.evaluate(() => window.__harness.getTabState());
    throw new Error(error.message + "\\nTabs: " + JSON.stringify(tabs) + "\\nWorker events: " + JSON.stringify(events));
  });

  const beforeReplacementAck = await page.evaluate(() => window.__harness.readState());
  assert.equal(beforeReplacementAck.cursor, "0", "Recipient cursor advanced before replacement processor ACK");
  assert.equal(beforeReplacementAck.senderSequence, "0", "Sender sequence advanced before replacement processor ACK");
  const request = await page.evaluate(() => {
    const item = window.__harness.events.find(event => event.type === "PROCESS_INBOX_RECORD" && event.tab === 1);
    return {
      requestId: item.requestId, record: item.record,
      message: item.resolution.message, keySlot: item.resolution.matchedKeySlot
    };
  });
  const pageHandoffRequestId = "page-handoff-" + request.requestId;
  await page.evaluate(args => window.__harness.processChat(
    1, args.requestId, args.record, args.message, args.keySlot
  ), { ...request, requestId: pageHandoffRequestId });
  await page.waitForFunction(requestId =>
    window.__harness.events.some(event => event.type === "INBOX_CHAT_RESULT" && event.requestId === requestId),
    pageHandoffRequestId
  );
  const handoff = await page.evaluate(requestId =>
    window.__harness.events.find(event => event.type === "INBOX_CHAT_RESULT" && event.requestId === requestId),
    pageHandoffRequestId
  );
  assert.equal(handoff.ok, true, "Page chat handoff did not complete");
  assert.equal(handoff.result.duplicate, true, "Page handoff repeated Worker-side chat side effects");
  await page.evaluate(requestId => window.__harness.ack(1, requestId, true), request.requestId);
  await page.waitForFunction(async () => {
    const state = await window.__harness.readState();
    return state.cursor === "1" && state.senderSequence === "1";
  }, { timeout: 15000 });
  const finalState = await page.evaluate(() => window.__harness.readState());
  assert.deepEqual(finalState, { cursor: "1", senderSequence: "1", deliveryStatus: "delivered" });
  // Exercise reconnect only after all page ACKs have completed; this prevents
  // a deliberate CHANNEL_ERROR from interrupting an in-flight test ACK.
  await page.evaluate(() => window.__harness.simulateRealtimeReconnect(
    "ci-sharedworker-integration-token-refreshed".padEnd(72, "y")
  ));
  await page.waitForFunction(() => window.__harness.events.some(event =>
    event.type === "RECONNECT_RESULT" && event.ok === true && event.tokenMatchesExpected === true
  ), { timeout: 10000 });
  await page.waitForFunction(() => {
    const statuses = window.__harness.events.filter(event => event.type === "REALTIME_STATUS").map(event => event.status);
    return statuses.includes("CHANNEL_ERROR") && statuses.includes("SUBSCRIBED");
  }, { timeout: 10000 });
  await page.evaluate(() => window.__harness.status(1));
  await page.waitForFunction(() => window.__harness.events.some(event => event.type === "STATUS" && event.tab === 1));
  const finalStatus = await page.evaluate(() =>
    window.__harness.events.findLast(event => event.type === "STATUS" && event.tab === 1)
  );
  assert.equal(finalStatus.snapshot.stats.processed, 1, "Inbox record was not completed exactly once");
  assert.equal(finalStatus.snapshot.stats.blocked, 0, "SharedWorker reported blocked Inbox processing");
  const workerErrors = (await page.evaluate(() => window.__harness.events))
    .filter(event => event.type === "WORKER_ERROR");
  assert.equal(workerErrors.length, 0,
    "SharedWorker emitted an error during the integration scenario: " + JSON.stringify(workerErrors));
  assert.deepEqual(pageErrors, []);
  await context.close();

  // Simulate a complete browser restart with the same persistent profile.
  context = await chromium.launchPersistentContext(userDataDir, { headless: true, serviceWorkers: "block" });
  const reopenedPage = await context.newPage();
  const reopenErrors = [];
  reopenedPage.on("pageerror", error => reopenErrors.push(error.stack || error.message));
  await reopenedPage.goto(new URL("tests/sharedworker-inbox-harness.html?preserve=1", baseURL).href, { waitUntil: "load" });
  await reopenedPage.waitForFunction(() => window.__harnessReady === true);
  const persistedBeforeReconnect = await reopenedPage.evaluate(() => window.__harness.readState());
  assert.deepEqual(persistedBeforeReconnect, { cursor: "1", senderSequence: "1", deliveryStatus: "delivered" },
    "IndexedDB state did not survive a full browser-context restart");
  await reopenedPage.evaluate(() => window.__harness.connectTab());
  await reopenedPage.waitForFunction(() => window.__harness.getTabState()[0]?.connected === true);
  await reopenedPage.evaluate(() => window.__harness.recover(0));
  await reopenedPage.waitForFunction(() => window.__harness.events.some(event => event.type === "RECOVERY_DONE"), { timeout: 15000 });
  await reopenedPage.evaluate(() => window.__harness.status(0));
  await reopenedPage.waitForFunction(() => window.__harness.events.some(event => event.type === "STATUS" && event.tab === 0));
  const reopened = await reopenedPage.evaluate(async () => ({
    state: await window.__harness.readState(),
    processed: window.__harness.events.findLast(event => event.type === "STATUS" && event.tab === 0).snapshot.stats.processed,
    deliveredRecords: window.__harness.events.filter(event => event.type === "PROCESS_INBOX_RECORD").length
  }));
  assert.deepEqual(reopened.state, persistedBeforeReconnect);
  assert.equal(reopened.processed, 0, "Previously committed Inbox row was processed again after browser restart");
  assert.equal(reopened.deliveredRecords, 0, "Durable recovery replayed an already committed Inbox row after browser restart");
  assert.deepEqual(reopenErrors, []);
  console.log("PASS: early Auth update queued during CONNECT; refreshed JWT used after simulated Realtime reconnect; channel error/re-subscribe observed; encrypted Inbox ACK/failover committed once; full browser-context restart preserved IndexedDB cursor and prevented replay.");
} finally {
  await context?.close();
  await rm(generatedWorkerPath, { force: true });
  await rm(userDataDir, { recursive: true, force: true });
}
