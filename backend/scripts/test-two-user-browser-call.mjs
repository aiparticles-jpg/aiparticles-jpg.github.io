import assert from "node:assert/strict";
import { Client } from "pg";
import { chromium } from "playwright";

// End-to-end test uses two isolated browser contexts and real production services.
// Production-origin run separates worker module failures from local TLS/static-server behavior.
// Browser contexts remain isolated while Supabase is shared.
const PROJECT_REF = "lcmccpecmtnqknthtijl";
const SUPABASE_ORIGIN = `https://${PROJECT_REF}.supabase.co`;
// Use the deployed app by default; the workflow can override this for a preview origin.
const BASE_URL = process.env.VOICELINK_BASE_URL || "https://aiparticles-jpg.github.io/";
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY;
const SUPABASE_DB_URL = process.env.SUPABASE_DB_URL;

function requireConfig() {
  assert.equal(new URL(SUPABASE_URL || "https://invalid.example").origin, SUPABASE_ORIGIN,
    "SUPABASE_URL must point to the VoiceLink production project.");
  assert.ok(SUPABASE_PUBLISHABLE_KEY?.startsWith("sb_publishable_"),
    "SUPABASE_PUBLISHABLE_KEY is missing or is not a publishable key.");
  const db = new URL(SUPABASE_DB_URL || "postgres://invalid");
  assert.ok(["postgres:", "postgresql:"].includes(db.protocol), "SUPABASE_DB_URL is invalid.");
  assert.ok(db.hostname.endsWith(".pooler.supabase.com"), "SUPABASE_DB_URL must use the Supabase session pooler.");
  assert.equal(decodeURIComponent(db.username), "postgres." + PROJECT_REF,
    "SUPABASE_DB_URL points to a different Supabase project.");
  assert.equal(db.port, "5432", "SUPABASE_DB_URL must use port 5432.");
}


async function readPeerSequenceState(page, peerId) {
  return page.evaluate(async peer => {
    const db = await new Promise((resolve, reject) => { const r=indexedDB.open("voicelink-local"); r.onsuccess=()=>resolve(r.result); r.onerror=()=>reject(r.error); });
    try { return await new Promise((resolve,reject)=>{ const tx=db.transaction("meta","readonly"); const r=tx.objectStore("meta").get("supabase_sequence:"+peer); r.onsuccess=()=>resolve({outgoing:String(r.result?.outgoing||"0"),incoming:String(r.result?.incoming||"0")}); r.onerror=()=>reject(r.error); }); }
    finally { db.close(); }
  }, peerId);
}
async function setPeerIncomingSequence(page, peerId, incoming) {
  await page.evaluate(async ({peer,value}) => {
    const db=await new Promise((resolve,reject)=>{const r=indexedDB.open("voicelink-local");r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
    try { await new Promise((resolve,reject)=>{const tx=db.transaction("meta","readwrite"),s=tx.objectStore("meta"),r=s.get("supabase_sequence:"+peer);r.onsuccess=()=>{const v=r.result||{key:"supabase_sequence:"+peer,outgoing:"0",incoming:"0"};v.incoming=value;s.put(v);};tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||new Error("Sequence transaction aborted."));}); }
    finally {db.close();}
  },{peer:peerId,value:String(incoming)});
}
async function readPeerQuarantine(page, recipientId) {
  return page.evaluate(async recipient => {
    const db=await new Promise((resolve,reject)=>{const r=indexedDB.open("voicelink-local");r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
    try {return await new Promise((resolve,reject)=>{const tx=db.transaction("supabase_inbox_quarantine","readonly"),r=tx.objectStore("supabase_inbox_quarantine").index("recipient_id").getAll(recipient);r.onsuccess=()=>resolve(r.result||[]);r.onerror=()=>reject(r.error);});}
    finally {db.close();}
  },recipientId);
}

function authUserId(page) {
  return page.evaluate(() => {
    const raw = localStorage.getItem("voicelink-supabase-auth-v1");
    if (!raw) return null;
    try { return JSON.parse(raw)?.user?.id?.toLowerCase() || null; }
    catch { return null; }
  });
}

async function bootUser(context, label, failures, pages, temporaryUserIds) {
  const page = await context.newPage();
  pages.push([label, page]);
  page.on("pageerror", error => failures.push(label + " pageerror: " + (error.stack || error.message)));
  page.on("console", message => {
    if (message.type() === "error") failures.push(label + " console: " + message.text());
  });
  page.on("requestfailed", request => {
    if (/sharedworker|conversation-repository|supabase\.co|jsdelivr\.net/.test(request.url())) {
      failures.push(label + " requestfailed: " + request.url() + " :: " + (request.failure()?.errorText || "unknown"));
    }
  });
  page.on("response", response => {
    if (/sharedworker|conversation-repository|local-store|supabase-inbox/.test(response.url()) && !response.ok()) {
      failures.push(label + " worker module HTTP " + response.status() + ": " + response.url());
    }
  });
  await page.goto(BASE_URL, { waitUntil: "domcontentloaded", timeout: 45000 });
  await page.waitForFunction(
    () => document.documentElement.dataset.voicelinkBooted === "true",
    null,
    { timeout: 60000 }
  );
  await page.waitForFunction(() => {
    const raw = localStorage.getItem("voicelink-supabase-auth-v1");
    try { return !!JSON.parse(raw || "null")?.user?.id; } catch { return false; }
  }, null, { timeout: 45000 });
  const userId = await authUserId(page);
  if (userId) temporaryUserIds.push(userId);
  await page.waitForFunction(
    () => (window.__vlSharedWorkerEvents || []).some(event => event.type === "CONNECTED"),
    null,
    { timeout: 20000 }
  );
  assert.match(userId || "", /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, label + " did not receive an anonymous Supabase Auth UUID.");
  assert.equal(await page.locator("#vl-startup-failure").isVisible(), false, label + " showed startup failure.");
  console.log(`PASS: ${label} booted with independent Supabase Auth user ${userId.slice(0, 8)}…`);
  return { page, userId };
}

async function waitForContact(page, peerId, label) {
  await page.waitForFunction(id =>
    !!document.querySelector(`.contact-list-item[data-peer="${id}"]`),
    peerId,
    { timeout: 90000 }
  );
  console.log(`PASS: ${label} saved the other user as a contact.`);
}

async function callDiagnostics(page) {
  return page.evaluate(async () => {
    const pcs = window.__vlPeerConnections || [];
    const result = [];
    for (const pc of pcs) {
      let audioStats = [];
      try {
        const stats = await pc.getStats();
        audioStats = Array.from(stats.values())
          .filter(item => item.type === "inbound-rtp" || item.type === "outbound-rtp")
          .filter(item => item.kind === "audio" || item.mediaType === "audio")
          .map(item => ({
            type: item.type,
            packets: item.type === "inbound-rtp" ? item.packetsReceived : item.packetsSent,
            bytes: item.type === "inbound-rtp" ? item.bytesReceived : item.bytesSent
          }));
      } catch {}
      result.push({
        connectionState: pc.connectionState,
        iceConnectionState: pc.iceConnectionState,
        signalingState: pc.signalingState,
        localAudioTracks: pc.getSenders().map(sender => sender.track)
          .filter(track => track?.kind === "audio")
          .map(track => ({ readyState: track.readyState, enabled: track.enabled })),
        remoteAudioTracks: pc.getReceivers().map(receiver => receiver.track)
          .filter(track => track?.kind === "audio")
          .map(track => ({ readyState: track.readyState, enabled: track.enabled })),
        audioStats
      });
    }
    return result;
  });
}

async function dumpFailure(pages, pageErrors, rtpSnapshots) {
  for (const [label, page] of pages) {
    try {
      const details = await page.evaluate(() => ({
        booted: document.documentElement.dataset.voicelinkBooted,
        appNotice: document.querySelector("#app-notice")?.textContent || "",
        callError: document.querySelector("#call-error-message")?.textContent || "",
        incomingVisible: !!document.querySelector("#answer-incoming") &&
          !document.querySelector("#answer-incoming").classList.contains("hidden"),
        callScreenVisible: !!document.querySelector("#call-screen") &&
          !document.querySelector("#call-screen").classList.contains("hidden"),
        debug: (document.querySelector("#debug-log")?.textContent || "").slice(-14000),
        secureContext: window.isSecureContext,
        sharedWorkerAvailable: typeof SharedWorker === "function",
        sharedWorkerEvents: window.__vlSharedWorkerEvents || [],
        peerConnections: (window.__vlPeerConnections || []).map(pc => ({
          connectionState: pc.connectionState,
          iceConnectionState: pc.iceConnectionState,
          signalingState: pc.signalingState
        }))
      }));
      console.error(`--- ${label} diagnostics ---\n` + JSON.stringify(details, null, 2));
    } catch (error) {
      console.error(label + " diagnostics unavailable: " + error.message);
    }
  }
  if (pageErrors.length) console.error("Uncaught browser errors:\n" + pageErrors.join("\n"));
}

requireConfig();
const db = new Client({
  connectionString: SUPABASE_DB_URL,
  ssl: { rejectUnauthorized: false },
  connectionTimeoutMillis: 15000
});
const temporaryUserIds = [];
const pages = [];
const pageErrors = [];
const rtpSnapshots = { A: null, B: null };
let browser;

try {
  await db.connect();
  const identity = await db.query("select current_database() as db, current_setting('server_version') as version");
  console.log("Connected to VoiceLink Supabase:", identity.rows[0].db, "| PostgreSQL", identity.rows[0].version);

  browser = await chromium.launch({
    headless: true,
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      "--autoplay-policy=no-user-gesture-required",
      "--ignore-certificate-errors",
      "--allow-insecure-localhost",
      "--disable-features=WebRtcHideLocalIpsWithMdns"
    ]
  });

  async function createIndependentContext(label) {
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    await context.grantPermissions(["microphone", "notifications"], { origin: new URL(BASE_URL).origin });
    context.on("weberror", webError => {
      let detail = String(webError);
      try {
        const error = webError.error();
        detail = error?.stack || error?.message || detail;
      } catch {}
      pageErrors.push(label + " worker/page webError: " + detail);
    });
    context.on("requestfailed", request => {
      if (/sharedworker|conversation-repository|supabase\.co|jsdelivr\\.net/.test(request.url())) {
        pageErrors.push(label + " context requestfailed: " + request.url() + " :: " + (request.failure()?.errorText || "unknown"));
      }
    });
    context.on("response", response => {
      if (/sharedworker|conversation-repository|local-store|supabase-inbox/.test(response.url()) && !response.ok()) {
        pageErrors.push(label + " context worker module HTTP " + response.status() + ": " + response.url());
      }
    });
    await context.addInitScript(({ label }) => {
      // Keep the real application and real Supabase SDK. Only OneSignal is stubbed:
      // push delivery is not the call transport under test.
      const pushSubscription = {
        id: label === "A" ? "31ebe68c-faa7-4c2e-8363-5003c1556b97" : "6f2c44c8-c6a0-40b5-bd94-2b8bd1d200ee",
        optedIn: true,
        optIn: async () => {}
      };
      const oneSignal = {
        init: async () => {},
        login: async externalId => { oneSignal.User.externalId = externalId; },
        Notifications: { requestPermission: async () => {} },
        User: { PushSubscription: pushSubscription }
      };
      window.OneSignal = oneSignal;
      window.OneSignalDeferred = {
        push(callback) { queueMicrotask(() => callback(oneSignal)); }
      };
      if (window.Notification) {
        Object.defineProperty(window.Notification, "permission", {
          configurable: true,
          get: () => "granted"
        });
        window.Notification.requestPermission = async () => "granted";
      }

      if (window.top === window) {
        try { localStorage.setItem("vl.debugMode.v1", "1"); } catch {}
      }
      Object.defineProperty(navigator, "share", { configurable: true, value: undefined });

      // Observe SharedWorker lifecycle and messages without changing their payloads.
      const NativeSharedWorker = window.SharedWorker;
      window.__vlSharedWorkerEvents = [];
      if (typeof NativeSharedWorker === "function") {
        window.SharedWorker = new Proxy(NativeSharedWorker, {
          construct(target, args) {
            const worker = Reflect.construct(target, args);
            const name = String(args[1]?.name || "unnamed");
            worker.addEventListener("error", event => {
              window.__vlSharedWorkerEvents.push({
                worker: name, type: "WORKER_ERROR_EVENT",
                message: String(event.message || "SharedWorker error"),
                filename: String(event.filename || ""), lineno: Number(event.lineno || 0)
              });
            });
            worker.port.addEventListener("message", event => {
              const data = event.data || {};
              if (["READY", "CONNECTED", "WORKER_ERROR", "REALTIME_STATUS",
                   "CONVERSATION_REPOSITORY_RESULT", "RECOVERY_DONE"].includes(data.type)) {
                window.__vlSharedWorkerEvents.push({
                  worker: name, type: data.type, status: data.status || null,
                  message: String(data.message || data.error || "").slice(0, 300),
                  cursor: data.cursor == null ? null : String(data.cursor)
                });
              }
            });
            worker.port.addEventListener("messageerror", () => {
              window.__vlSharedWorkerEvents.push({ worker: name, type: "MESSAGE_ERROR" });
            });
            return worker;
          }
        });
      }

      // Observe native RTCPeerConnections without replacing their implementation.
      const NativePeerConnection = window.RTCPeerConnection;
      window.__vlPeerConnections = [];
      if (typeof NativePeerConnection === "function") {
        window.RTCPeerConnection = new Proxy(NativePeerConnection, {
          construct(target, args) {
            const pc = Reflect.construct(target, args);
            window.__vlPeerConnections.push(pc);
            return pc;
          }
        });
      }
    }, { label });
    await context.route("https://signal-backend-9tai.onrender.com/**", route => {
      const url = new URL(route.request().url());
      if (url.pathname === "/v1/register-device") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ok: true,
            attestation: "ci-test-attestation",
            issued_at: Date.now(),
            expires_at: Date.now() + 300000
          })
        });
      }
      return route.fulfill({ status: 200, contentType: "application/json", body: '{"ok":true}' });
    });
    await context.route("https://lcmccpecmtnqknthtijl.supabase.co/rest/v1/rpc/register_device_attestation", route =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, registered: true })
      })
    );
    return context;
  }

  const contextA = await createIndependentContext("A");
  const contextB = await createIndependentContext("B");
  const userA = await bootUser(contextA, "User A", pageErrors, pages, temporaryUserIds);
  const userB = await bootUser(contextB, "User B", pageErrors, pages, temporaryUserIds);
  assert.notEqual(userA.userId, userB.userId,
    "The two browser contexts unexpectedly share one Supabase Auth identity.");

  // User A creates a real one-time invitation through the production UI and RPC.
  await userA.page.locator("#profile-dock-button").click();
  await userA.page.locator("#profile-screen").waitFor({ state: "visible" });
  await userA.page.locator("#invite-contact-name").fill("CI User B");
  await userA.page.locator("#create-invite").click();
  await userA.page.waitForFunction(() => {
    const value = document.querySelector("#invite-url")?.textContent?.trim() || "";
    return !document.querySelector("#invitation-screen")?.classList.contains("hidden") &&
      value.startsWith("https://") && value.includes("#contact=");
  }, null, { timeout: 45000 });
  const invitationUrl = (await userA.page.locator("#invite-url").textContent()).trim();
  assert.ok(invitationUrl.startsWith(BASE_URL.replace(/\/$/, "")) || invitationUrl.startsWith("https://"),
    "User A invitation URL is malformed.");
  console.log("PASS: User A created a one-time invitation through the real app and Supabase RPC.");

  // User B imports the exact invitation through the production UI. This redeems
  // the invitation and sends the encrypted first contact_accept Inbox message.
  await userB.page.locator("#add-contact-fab").click();
  await userB.page.locator("#contact-package").fill(invitationUrl);
  await userB.page.locator("#contact-invitation-details").waitFor({ state: "visible", timeout: 45000 });
  await userB.page.locator("#contact-name").fill("CI User A");
  await userB.page.locator("#import-contact").click();
  await waitForContact(userB.page, userA.userId, "User B");
  await waitForContact(userA.page, userB.userId, "User A");
  console.log("PASS: invitation redemption and encrypted contact acceptance completed in both independent contexts.");

  // Leave the invitation screen and open the actual contact cards.
  await userA.page.locator("#invitation-screen-back").click();
  await userA.page.locator("#profile-screen-back").click();
  await userA.page.locator(`.contact-list-item[data-peer="${userB.userId}"]`).click();
  await userB.page.locator("#contact-screen").waitFor({ state: "visible" });

  // Establish a real first sender sequence through the ordinary chat UI.
  const baselineMessage = "CI sequence baseline " + crypto.randomUUID();
  await userA.page.locator("#chat-message").fill(baselineMessage);
  await userA.page.locator("#send-chat-message").click();
  await userA.page.waitForFunction(() => document.querySelector("#chat-message")?.value === "", null, { timeout: 15000 });
  await userB.page.waitForFunction(text => (document.querySelector("#chat-events")?.textContent || "").includes(text), baselineMessage, { timeout: 45000 });

  // Cause a genuine sender_seq gap while keeping the encrypted message and Supabase row real.
  const sequenceA = await readPeerSequenceState(userA.page, userB.userId);
  if (BigInt(sequenceA.outgoing) <= 0n) throw new Error("User A has no established outgoing sender sequence after baseline message.");
  // Wait for the recipient's durable ACK of the baseline before changing its counter;
  // otherwise the baseline processor can legitimately commit over the test mutation.
  await userB.page.waitForFunction(async ({ peer, expected }) => {
    const db = await new Promise((resolve, reject) => { const r=indexedDB.open("voicelink-local"); r.onsuccess=()=>resolve(r.result); r.onerror=()=>reject(r.error); });
    try { return await new Promise((resolve,reject) => { const tx=db.transaction("meta","readonly"), r=tx.objectStore("meta").get("supabase_sequence:"+peer); r.onsuccess=()=>resolve(String(r.result?.incoming||"0")===expected); r.onerror=()=>reject(r.error); }); }
    finally { db.close(); }
  }, { peer: userA.userId, expected: sequenceA.outgoing }, { timeout: 15000 });
  await userB.page.waitForTimeout(1200);
  const settledBaselineState = await readPeerSequenceState(userB.page, userA.userId);
  if (settledBaselineState.incoming !== sequenceA.outgoing) throw new Error("Recipient sequence did not settle at the baseline: " + JSON.stringify({ sequenceA, settledBaselineState }));
  const gapMessage = "CI quarantine recovery " + crypto.randomUUID();
  const forcedIncoming = (BigInt(sequenceA.outgoing) - 1n).toString();
  await setPeerIncomingSequence(userB.page, userA.userId, forcedIncoming);
  const verifiedForcedState = await readPeerSequenceState(userB.page, userA.userId);
  console.log("Sequence-gap setup:", JSON.stringify({ sender: sequenceA, recipient: verifiedForcedState, forcedIncoming }));
  if (verifiedForcedState.incoming !== forcedIncoming) throw new Error("Failed to set recipient incoming sender sequence; expected " + forcedIncoming + ", got " + verifiedForcedState.incoming);
  await userB.page.waitForTimeout(1000);
  const stableForcedState = await readPeerSequenceState(userB.page, userA.userId);
  if (stableForcedState.incoming !== forcedIncoming) throw new Error("A delayed Inbox processor overwrote the forced gap before send: " + JSON.stringify(stableForcedState));
  await userA.page.locator("#chat-message").fill(gapMessage);
  await userA.page.waitForFunction(() => {
    const button = document.querySelector("#send-chat-message");
    return !!button && !button.disabled && document.querySelector("#chat-message")?.value.trim().length > 0;
  }, null, { timeout: 10000 });
  await userA.page.locator("#send-chat-message").click();
  await userA.page.waitForFunction(() => document.querySelector("#chat-message")?.value === "", null, { timeout: 15000 });
  await userB.page.waitForFunction(() => (document.querySelector("#debug-log")?.textContent || "").includes("помещено в карантин из-за пропуска sender_seq"), null, { timeout: 45000 });
  const quarantined = await readPeerQuarantine(userB.page, userB.userId);
  if (!quarantined.some(item => item.reason === "sender_sequence_gap" && item.record?.sender_id === userA.userId)) throw new Error("Real encrypted chat event was not persisted in sender_sequence_gap quarantine.");
  console.log("PASS: real encrypted chat event was durably quarantined for sender_seq gap.");

  // Keep the sender sequence genuinely behind. RECOVER must backfill the
  // missing baseline event from durable Supabase Inbox history itself.
  const preRecoverState = await readPeerSequenceState(userB.page, userA.userId);
  if (preRecoverState.incoming !== forcedIncoming) {
    throw new Error("Sender sequence gap was repaired before explicit recovery: " + JSON.stringify({ forcedIncoming, preRecoverState }));
  }
  // Simulate the exact Service Worker message delivered by OneSignalSDKWorker.js
  // after notificationclick. Do not dispatch visibilitychange: Firefox may leave
  // the app tab hidden.
  const subscribedCountBeforeRecover = await userB.page.evaluate(() =>
    (window.__vlSharedWorkerEvents || []).filter(event => event.type === "REALTIME_STATUS" && event.status === "SUBSCRIBED").length);
  await userB.page.evaluate(() => navigator.serviceWorker.dispatchEvent(new MessageEvent("message", {
    data: { type: "VL_NOTIFICATION_CLICKED", data: { event: "incoming_call", sender_id: "e2e-notification-click" } }
  })));
  await userB.page.waitForFunction(() =>
    (document.querySelector("#debug-log")?.textContent || "").includes("Получено сообщение VL_NOTIFICATION_CLICKED"),
    null, { timeout: 10000 });
  await userB.page.waitForFunction(() =>
    (document.querySelector("#debug-log")?.textContent || "").includes("запрос durable recovery: notificationclick"),
    null, { timeout: 10000 });
  await userB.page.waitForFunction(() =>
    (document.querySelector("#debug-log")?.textContent || "").includes("Карантинная запись восстановлена:"),
    null, { timeout: 15000 });
  const subscribedCountAfterRecover = await userB.page.evaluate(() =>
    (window.__vlSharedWorkerEvents || []).filter(event => event.type === "REALTIME_STATUS" && event.status === "SUBSCRIBED").length);
  if (subscribedCountAfterRecover !== subscribedCountBeforeRecover) throw new Error("Realtime re-subscribed during the RECOVER assertion; recovery was not isolated to the explicit request.");
  await userB.page.waitForFunction(text => (document.querySelector("#chat-events")?.textContent || "").includes(text), gapMessage, { timeout: 45000 });
  const expectedRecoveredIncoming = (BigInt(sequenceA.outgoing) + 1n).toString();
  await userB.page.waitForFunction(async ({ peer, expected }) => {
    const db = await new Promise((resolve, reject) => { const r=indexedDB.open("voicelink-local"); r.onsuccess=()=>resolve(r.result); r.onerror=()=>reject(r.error); });
    try { return await new Promise((resolve, reject) => { const tx=db.transaction("meta","readonly"), r=tx.objectStore("meta").get("supabase_sequence:"+peer); r.onsuccess=()=>resolve(String(r.result?.incoming||"0")===expected); r.onerror=()=>reject(r.error); }); }
    finally { db.close(); }
  }, { peer: userA.userId, expected: expectedRecoveredIncoming }, { timeout: 15000 });
  const recoveredSequenceState = await readPeerSequenceState(userB.page, userA.userId);
  if (recoveredSequenceState.incoming !== expectedRecoveredIncoming) {
    throw new Error("RECOVER did not backfill the missing sender sequence before delivering the quarantined message: " + JSON.stringify({ expectedRecoveredIncoming, recoveredSequenceState }));
  }
  await userB.page.waitForFunction(async () => {
    const db=await new Promise((resolve,reject)=>{const r=indexedDB.open("voicelink-local");r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
    try{return await new Promise((resolve,reject)=>{const tx=db.transaction("supabase_inbox_quarantine","readonly"),r=tx.objectStore("supabase_inbox_quarantine").getAll();r.onsuccess=()=>resolve(!(r.result||[]).some(item=>item.reason==="sender_sequence_gap"));r.onerror=()=>reject(r.error);});}
    finally{db.close();}
  }, null, { timeout: 45000 });
  console.log("PASS: RECOVER replayed the quarantined message and cleared sender_seq quarantine.");

  await userA.page.locator("#contact-screen-call").click();

  // The callee must receive the real durable Inbox hello before accepting.
  await userB.page.locator("#answer-incoming").waitFor({ state: "visible", timeout: 90000 });
  console.log("PASS: User B received User A's authenticated incoming-call event.");
  await userB.page.locator("#answer-incoming").click();

  // Both pages must construct real RTCPeerConnections and exchange SDP/ICE
  // over the actual encrypted Supabase Inbox signaling path.
  await Promise.all([
    userA.page.waitForFunction(() => (window.__vlPeerConnections || []).length > 0, null, { timeout: 45000 }),
    userB.page.waitForFunction(() => (window.__vlPeerConnections || []).length > 0, null, { timeout: 45000 })
  ]);
  await Promise.all([
    userA.page.waitForFunction(() => window.__vlPeerConnections.some(pc => pc.connectionState === "connected"), null, { timeout: 90000 }),
    userB.page.waitForFunction(() => window.__vlPeerConnections.some(pc => pc.connectionState === "connected"), null, { timeout: 90000 })
  ]);
  console.log("PASS: both real RTCPeerConnections reached connectionState=connected.");

  // Require actual bidirectional audio RTP, not merely a successful SDP exchange.
  async function waitForBidirectionalAudio(page, label) {
    const deadline = Date.now() + 45000;
    let last = null;
    while (Date.now() < deadline) {
      last = await page.evaluate(async () => {
        const pc = (window.__vlPeerConnections || []).find(item => item.connectionState === "connected");
        if (!pc) return null;
        try {
          const reports = Array.from((await pc.getStats()).values());
          const inbound = reports.find(item =>
            item.type === "inbound-rtp" && (item.kind === "audio" || item.mediaType === "audio"));
          const outbound = reports.find(item =>
            item.type === "outbound-rtp" && (item.kind === "audio" || item.mediaType === "audio"));
          const localTrack = pc.getSenders().map(sender => sender.track)
            .find(track => track?.kind === "audio");
          const remoteTrack = pc.getReceivers().map(receiver => receiver.track)
            .find(track => track?.kind === "audio");
          return {
            connectionState: pc.connectionState,
            iceConnectionState: pc.iceConnectionState,
            inboundPackets: Number(inbound?.packetsReceived || 0),
            inboundBytes: Number(inbound?.bytesReceived || 0),
            outboundPackets: Number(outbound?.packetsSent || 0),
            outboundBytes: Number(outbound?.bytesSent || 0),
            localTrackReadyState: localTrack?.readyState || "absent",
            localTrackEnabled: localTrack?.enabled ?? false,
            remoteTrackReadyState: remoteTrack?.readyState || "absent",
            remoteTrackEnabled: remoteTrack?.enabled ?? false
          };
        } catch (error) {
          return { error: String(error?.stack || error) };
        }
      });
      if (last?.connectionState === "connected" &&
          last.inboundPackets >= 5 && last.outboundPackets >= 5 &&
          last.localTrackReadyState === "live" && last.remoteTrackReadyState === "live") {
        return last;
      }
      await page.waitForTimeout(250);
    }
    throw new Error(label + " did not produce bidirectional audio RTP within 45s; last snapshot=" + JSON.stringify(last));
  }

  const [rtpA, rtpB] = await Promise.all([
    waitForBidirectionalAudio(userA.page, "User A").then(snapshot => (rtpSnapshots.A = snapshot)),
    waitForBidirectionalAudio(userB.page, "User B").then(snapshot => (rtpSnapshots.B = snapshot))
  ]);
  console.log("PASS: bidirectional audio RTP is flowing on both peers:", JSON.stringify({ A: rtpA, B: rtpB }));

  const [statsA, statsB] = await Promise.all([
    callDiagnostics(userA.page),
    callDiagnostics(userB.page)
  ]);
  for (const [label, stats] of [["User A", statsA], ["User B", statsB]]) {
    const connected = stats.find(item => item.connectionState === "connected");
    assert.ok(connected, label + " has no connected PeerConnection.");
    assert.ok(connected.localAudioTracks.some(track => track.readyState === "live"),
      label + " has no live local audio track.");
    assert.ok(connected.remoteAudioTracks.some(track => track.readyState === "live"),
      label + " has no live remote audio track.");
    const snapshot = label === "User A" ? rtpA : rtpB;
    assert.ok(snapshot.outboundPackets > 0 && snapshot.inboundPackets > 0,
      label + " has no bidirectional audio RTP packets.");
  }
  console.log("PASS: bidirectional audio RTP is flowing; both users have live local and remote audio tracks.");
  assert.deepEqual(pageErrors, [], "One or both browser contexts reported uncaught JavaScript errors.");

  // End the call through the app UI and confirm both pages close the peer session.
  await userA.page.locator("#hangup").click();
  await Promise.all([
    userA.page.waitForFunction(() => (window.__vlPeerConnections || []).every(pc => pc.connectionState === "closed"), null, { timeout: 15000 }),
    userB.page.waitForFunction(() => (window.__vlPeerConnections || []).every(pc => pc.connectionState === "closed"), null, { timeout: 20000 })
  ]);
  console.log("PASS: hangup propagated and both PeerConnections closed.");
  console.log("ALL TWO-USER VOICELINK CALL E2E CHECKS PASSED.");
} catch (error) {
  await dumpFailure(pages, pageErrors, rtpSnapshots);
  throw error;
} finally {
  for (const [, page] of pages) {
    try { await page.context().close(); } catch {}
  }
  if (browser) await browser.close();

  if (temporaryUserIds.length) {
    try {
      const cleanup = await db.query(
        "delete from auth.users where id = any($1::uuid[])",
        [temporaryUserIds]
      );
      console.log("Cleanup: deleted", cleanup.rowCount, "temporary anonymous Auth users.");
    } catch (error) {
      console.error("WARNING: failed to clean up temporary Auth users:", error.message);
      throw error;
    }
  }
  await db.end().catch(() => {});
}
