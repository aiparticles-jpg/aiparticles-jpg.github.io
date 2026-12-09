import assert from "node:assert/strict";
import { chromium } from "playwright";
import { readFile, writeFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const baseURL = process.env.VOICELINK_BASE_URL || "http://127.0.0.1:4173/";
const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const userId = "11111111-1111-4111-8111-111111111111";
const senderId = "22222222-2222-4222-8222-222222222222";
const messageId = "33333333-3333-4333-8333-333333333333";
const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
const now = Math.floor(Date.now() / 1000);
const accessToken = [
  encode({ alg: "HS256", typ: "JWT" }),
  encode({ aud: "authenticated", role: "authenticated", sub: userId, iat: now, exp: now + 3600 })
].join(".") + ".ci-mock-signature";

const runtimeSource = await readFile(new URL("../js/sharedworker-inbox-runtime.js", import.meta.url), "utf8");
const sdkImport = 'import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm";';
if (!runtimeSource.includes(sdkImport)) throw new Error("SharedWorker Supabase SDK import marker not found");
let testWorkerSource = runtimeSource.replace(/from "\.\//g, 'from "../js/');
testWorkerSource = testWorkerSource.replace(
  sdkImport,
  'import { createClient } from "./sharedworker-supabase-realtime-mock.mjs";'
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
const generatedWorkerPath = path.join(testDirectory, "sharedworker-inbox-runtime.app-test.generated.mjs");
await writeFile(generatedWorkerPath, testWorkerSource, "utf8");

const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({ serviceWorkers: "block" });
  await context.route("https://lcmccpecmtnqknthtijl.supabase.co/auth/v1/signup**", async route => {
    await route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({
        access_token: accessToken, token_type: "bearer", expires_in: 3600,
        expires_at: now + 3600, refresh_token: "ci-mock-refresh-token",
        user: {
          id: userId, aud: "authenticated", role: "authenticated", email: "",
          is_anonymous: true, app_metadata: { provider: "anonymous", providers: ["anonymous"] },
          user_metadata: {}, created_at: new Date().toISOString()
        }
      })
    });
  });
  await context.route("https://lcmccpecmtnqknthtijl.supabase.co/realtime/**", route => route.abort());
  await context.routeWebSocket("wss://lcmccpecmtnqknthtijl.supabase.co/realtime/**", socket => {
    socket.close({ code: 1000, reason: "CI Realtime isolated" });
  });

  const workerUrl = new URL("tests/sharedworker-inbox-runtime.app-test.generated.mjs", baseURL).href;
  await context.addInitScript(`(() => {
    const NativeSharedWorker = window.SharedWorker;
    if (typeof NativeSharedWorker !== "function") return;
    window.__vlTestWorkerMessages = [];
    window.__vlTestWorkerConnected = false;
    window.__vlTestWorkerIsProcessor = null;
    function TrackedSharedWorker() {
      const worker = new NativeSharedWorker(${JSON.stringify(workerUrl)}, {
        name: "voicelink-inbox-runtime-v1", type: "module"
      });
      const port = worker.port;
      window.__vlTestWorkerPort = port;
      port.addEventListener("message", event => {
        const message = event.data || {};
        window.__vlTestWorkerMessages.push(message);
        if (message.type === "CONNECTED") {
          window.__vlTestWorkerConnected = true;
          window.__vlTestWorkerIsProcessor = message.isProcessor === true;
          port.postMessage({ type: "STATUS" });
        }
      });
      return worker;
    }
    TrackedSharedWorker.prototype = NativeSharedWorker.prototype;
    Object.setPrototypeOf(TrackedSharedWorker, NativeSharedWorker);
    window.SharedWorker = TrackedSharedWorker;
  })();`);

  // Seed real IndexedDB with an encrypted, authenticated Inbox fixture before the app starts.
  const seedPage = await context.newPage();
  await seedPage.goto(new URL("tests/sharedworker-inbox-harness.html", baseURL).href, { waitUntil: "load" });
  await seedPage.waitForFunction(() => window.__harnessReady === true);
  await seedPage.close();

  async function readState(page) {
    return page.evaluate(async ({ userId, senderId, messageId }) => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open("voicelink-local", 6);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        return await new Promise((resolve, reject) => {
          const tx = db.transaction(["meta", "conversation"], "readonly");
          const meta = tx.objectStore("meta");
          const values = {};
          const requests = [
            ["cursor", meta.get("supabase_inbox_cursor:" + userId)],
            ["sequence", meta.get("supabase_sequence:" + senderId)],
            ["conversation", tx.objectStore("conversation").get(messageId)]
          ];
          let remaining = requests.length;
          for (const [key, request] of requests) {
            request.onsuccess = () => {
              values[key] = request.result;
              if (--remaining === 0) resolve({
                cursor: String(values.cursor?.recipient_seq ?? "0"),
                senderSequence: String(values.sequence?.incoming ?? "0"),
                deliveryStatus: values.conversation?.delivery_status || null
              });
            };
            request.onerror = () => reject(request.error);
          }
          tx.onerror = () => reject(tx.error);
        });
      } finally { db.close(); }
    }, { userId, senderId, messageId });
  }

  const pageErrors = new Map();
  const page1 = await context.newPage();
  pageErrors.set(page1, []);
  page1.on("pageerror", error => pageErrors.get(page1).push(error.stack || error.message));
  await page1.goto(new URL("?vl-inbox-test-ack-delay=60000", baseURL).href, { waitUntil: "domcontentloaded" });
  await page1.waitForFunction(() => document.documentElement.dataset.voicelinkBooted === "true", { timeout: 45000 });
  await page1.waitForFunction(() => window.__vlTestWorkerConnected === true, { timeout: 30000 });
  await page1.waitForFunction(
    () => window.__vlTestWorkerMessages.some(message => message.type === "PROCESS_INBOX_RECORD"),
    { timeout: 30000 }
  ).catch(async error => {
    const diagnostics = await page1.evaluate(() => ({
      workerMessages: window.__vlTestWorkerMessages,
      debugLog: document.querySelector("#debug-log")?.textContent || "",
      supabaseStatus: document.querySelector("#supabase-status")?.textContent || ""
    }));
    throw new Error(error.message + "\\nApp diagnostics: " + JSON.stringify(diagnostics));
  });
  await delay(500);
  const beforeFailover = await readState(page1);
  assert.deepEqual(beforeFailover, { cursor: "0", senderSequence: "0", deliveryStatus: "delivered" },
    "App page advanced a cursor before its delayed ACK");

  const page2 = await context.newPage();
  pageErrors.set(page2, []);
  page2.on("pageerror", error => pageErrors.get(page2).push(error.stack || error.message));
  await page2.goto(new URL("?vl-inbox-test-multi-tab=1", baseURL).href, { waitUntil: "domcontentloaded" });
  await page2.waitForFunction(() => document.documentElement.dataset.voicelinkBooted === "true", { timeout: 45000 });
  await page2.waitForFunction(() => window.__vlTestWorkerConnected === true, { timeout: 30000 });
  assert.equal(await page2.evaluate(() => window.__vlTestWorkerIsProcessor), false,
    "Second app tab unexpectedly replaced the live processor before failover");

  await page1.close();
  await page2.waitForFunction(
    () => window.__vlTestWorkerMessages.some(message => message.type === "PROCESS_INBOX_RECORD"),
    { timeout: 30000 }
  );
  await page2.waitForFunction(async ({ userId, senderId, messageId }) => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("voicelink-local", 6);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction("meta", "readonly");
        const meta = tx.objectStore("meta");
        const cursorReq = meta.get("supabase_inbox_cursor:" + userId);
        const sequenceReq = meta.get("supabase_sequence:" + senderId);
        let cursor, sequence, count = 0;
        const check = () => {
          if (++count === 2) resolve(String(cursor?.recipient_seq ?? "0") === "1" &&
            String(sequence?.incoming ?? "0") === "1");
        };
        cursorReq.onsuccess = () => { cursor = cursorReq.result; check(); };
        sequenceReq.onsuccess = () => { sequence = sequenceReq.result; check(); };
        cursorReq.onerror = () => reject(cursorReq.error);
        sequenceReq.onerror = () => reject(sequenceReq.error);
      });
    } finally { db.close(); }
  }, { userId, senderId, messageId }, { timeout: 30000 });

  await page2.evaluate(() => window.__vlTestWorkerPort.postMessage({ type: "STATUS" }));
  await page2.waitForFunction(() =>
    window.__vlTestWorkerMessages.some(message => message.type === "STATUS" && message.snapshot?.stats?.processed === 1)
  );
  const finalState = await readState(page2);
  assert.deepEqual(finalState, { cursor: "1", senderSequence: "1", deliveryStatus: "delivered" });
  const workerErrors = await page2.evaluate(() =>
    window.__vlTestWorkerMessages.filter(message => message.type === "WORKER_ERROR")
  );
  assert.ok(workerErrors.length >= 1, "Failover did not exercise the interrupted page ACK path");
  assert.ok(workerErrors.every(message =>
    String(message.message || "").includes("Вкладка-обработчик Inbox отключилась до подтверждения обработки.")
  ), "Worker reported an unexpected error during real app failover");
  assert.deepEqual(pageErrors.get(page2), [], "Replacement app tab had uncaught JavaScript errors");
  console.log("PASS: actual VoiceLink app page delayed its ACK; second app tab took over after pagehide; real page handler processed the Inbox handoff; sender sequence and recipient cursor committed only after replacement ACK.");
  await context.close();
} finally {
  await browser.close();
  await rm(generatedWorkerPath, { force: true });
}
