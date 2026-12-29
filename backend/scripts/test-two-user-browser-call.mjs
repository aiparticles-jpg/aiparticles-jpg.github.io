import assert from "node:assert/strict";
import { Client } from "pg";
import { mkdir, readFile } from "node:fs/promises";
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
const INDEX_HTML = await readFile(new URL("../../index.html", import.meta.url), "utf8");
const APP_VERSION = INDEX_HTML.match(/id="app-version"[^>]*>Версия\s+([^<]+)/)?.[1]?.trim();
await mkdir("test-results", { recursive: true });
async function screenshot(page, name) {
  await page.screenshot({ path: `test-results/${name}.png`, fullPage: true });
  console.log(`SCREENSHOT: test-results/${name}.png`);
}
assert.ok(APP_VERSION, "Could not read the app version from index.html.");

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


async function readPairwiseContactRecord(page, contactSurrogate) {
  return page.evaluate(async surrogate => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("voicelink-local-pairwise-v2", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction("pairwise_contacts", "readonly");
        const request = tx.objectStore("pairwise_contacts").get(surrogate);
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error);
      });
    } finally { db.close(); }
  }, contactSurrogate);
}
async function readPairwiseContactCount(page) {
  return page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("voicelink-local-pairwise-v2", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction("pairwise_contacts", "readonly");
        const request = tx.objectStore("pairwise_contacts").getAll();
        request.onsuccess = () => resolve((request.result || []).filter(item =>
          /^[0-9a-f]{16}$/i.test(String(item?.contact_surrogate || ""))).length);
        request.onerror = () => reject(request.error);
      });
    } finally { db.close(); }
  });
}
async function waitForContactDeletionOutboxDrain(page, label) {
  await page.waitForFunction(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("voicelink-local-pairwise-v2", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction("pairwise_outbox", "readonly");
        const request = tx.objectStore("pairwise_outbox").getAll();
        request.onsuccess = () => resolve(!(request.result || []).some(item =>
          item?.operation === "delete_contact"));
        request.onerror = () => reject(request.error);
      });
    } finally { db.close(); }
  }, null, { timeout: 20000 });
  console.log("PASS: " + label + " completed server-side contact deletion through its Outbox.");
}
async function readPairwiseContactSurrogate(page) {
  return page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("voicelink-local-pairwise-v2", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction("pairwise_contacts", "readonly");
        const request = tx.objectStore("pairwise_contacts").getAll();
        request.onsuccess = () => {
          const record = (request.result || []).find(item =>
            /^[0-9a-f]{16}$/i.test(String(item?.contact_surrogate || "")));
          resolve(record?.contact_surrogate || null);
        };
        request.onerror = () => reject(request.error);
      });
    } finally { db.close(); }
  });
}
async function readPairwiseSequenceState(page, contactSurrogate) {
  return page.evaluate(async surrogate => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("voicelink-local-pairwise-v2", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction("pairwise_sequence", "readonly");
        const request = tx.objectStore("pairwise_sequence").get(surrogate);
        request.onsuccess = () => resolve({
          outgoing: String(request.result?.outgoing || "0"),
          incoming: String(request.result?.incoming || "0")
        });
        request.onerror = () => reject(request.error);
      });
    } finally { db.close(); }
  }, contactSurrogate);
}
async function waitForPairwiseContact(page, label) {
  // Poll IndexedDB from Node. An async predicate passed to waitForFunction can
  // be treated as a truthy Promise by some Playwright/runtime combinations,
  // returning before the IndexedDB request has completed.
  const deadline = Date.now() + 12000;
  let surrogate = null;
  while (Date.now() < deadline) {
    surrogate = await page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open("voicelink-local-pairwise-v2", 1);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        if (!db.objectStoreNames.contains("pairwise_contacts")) return null;
        return await new Promise((resolve, reject) => {
          const tx = db.transaction("pairwise_contacts", "readonly");
          const request = tx.objectStore("pairwise_contacts").getAll();
          request.onsuccess = () => {
            const record = (request.result || []).find(item =>
              /^[0-9a-f]{16}$/i.test(String(item?.contact_surrogate || "")));
            resolve(record?.contact_surrogate || null);
          };
          request.onerror = () => reject(request.error);
        });
      } finally { db.close(); }
    });
    if (/^[0-9a-f]{16}$/i.test(String(surrogate || ""))) break;
    await page.waitForTimeout(100);
  }
  assert.match(String(surrogate || ""), /^[0-9a-f]{16}$/i,
    label + " did not persist a pairwise contact surrogate.");
  await page.waitForFunction(value =>
    !!document.querySelector('.contact-list-item[data-peer="pairwise:' + value + '"]'),
    surrogate, { timeout: 12000 });
  console.log(`PASS: ${label} saved the contact under its own viewer-specific surrogate.`);
  return surrogate;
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
  let expectedHealthFailurePending = 0;
  page.on("console", message => {
    if (message.type() !== "error") return;
    const text = message.text();
    if (/signal-backend-9tai\.onrender\.com\/api\/health/.test(text)) {
      expectedHealthFailurePending++;
      return;
    }
    if (text === "Failed to load resource: net::ERR_FAILED" && expectedHealthFailurePending > 0) {
      expectedHealthFailurePending--;
      return;
    }
    failures.push(label + " console: " + text);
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
  await page.goto(BASE_URL, { waitUntil: "domcontentloaded", timeout: 10000 });
  await page.waitForFunction(
    () => document.documentElement.dataset.voicelinkBooted === "true",
    null,
    { timeout: 10000 }
  );
  await page.waitForFunction(() => {
    const raw = localStorage.getItem("voicelink-supabase-auth-v1");
    try { return !!JSON.parse(raw || "null")?.user?.id; } catch { return false; }
  }, null, { timeout: 10000 });
  const userId = await authUserId(page);
  if (userId) temporaryUserIds.push(userId);
  await page.waitForFunction(
    () => (window.__vlSharedWorkerEvents || []).some(event => event.type === "CONNECTED"),
    null,
    { timeout: 10000 }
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
    { timeout: 12000 }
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
      await screenshot(page, "failure-" + label.toLowerCase());
    } catch (error) {
      console.error(label + " failure screenshot unavailable: " + error.message);
    }
    try {
      const details = await page.evaluate(async () => ({
        booted: document.documentElement.dataset.voicelinkBooted,
        appNotice: document.querySelector("#app-notice")?.textContent || "",
        callError: document.querySelector("#call-error-message")?.textContent || "",
        invitationStatus: document.querySelector("#more-contacts-invitation-status")?.textContent || "",
        redemptionStatus: document.querySelector("#qr-status")?.textContent || "",
        incomingVisible: !!document.querySelector("#answer-incoming") &&
          !document.querySelector("#answer-incoming").classList.contains("hidden"),
        callScreenVisible: !!document.querySelector("#call-screen") &&
          !document.querySelector("#call-screen").classList.contains("hidden"),
        debug: (document.querySelector("#debug-log")?.textContent || "").slice(-14000),
        secureContext: window.isSecureContext,
        sharedWorkerAvailable: typeof SharedWorker === "function",
        sharedWorkerEvents: window.__vlSharedWorkerEvents || [],
        pairwiseContacts: await new Promise((resolve, reject) => {
          const request = indexedDB.open("voicelink-local-pairwise-v2", 1);
          request.onsuccess = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains("pairwise_contacts")) { db.close(); resolve([]); return; }
            const tx = db.transaction("pairwise_contacts", "readonly");
            const get = tx.objectStore("pairwise_contacts").getAll();
            get.onsuccess = () => {
              const rows = (get.result || []).map(item => ({
                contact_surrogate: item.contact_surrogate,
                conversation_context: item.conversation_context,
                display_name: item.display_name,
                local_is_canonical_a: item.local_is_canonical_a,
                invitation_key_hash: item.invitation_key_hash,
                current_outgoing_secret_present: typeof item.current_outgoing_secret === "string",
                permission_ciphertext_present: typeof item.permission_ciphertext === "string",
                last_interaction_at: item.last_interaction_at || null
              }));
              db.close();
              resolve(rows);
            };
            get.onerror = () => { db.close(); reject(get.error); };
          };
          request.onerror = () => reject(request.error);
        }),
        storeDiagnostics: await (async () => {
          const names = ["invitations", "pairwise_inbox_pending",  "pairwise_meta"];
          const records = {};
          for (const name of names) {
            records[name] = await new Promise((resolve, reject) => {
              const request = indexedDB.open("voicelink-local-pairwise-v2", 1);
              request.onsuccess = () => {
                const db = request.result;
                if (!db.objectStoreNames.contains(name)) { db.close(); resolve([]); return; }
                const tx = db.transaction(name, "readonly");
                const get = tx.objectStore(name).getAll();
                get.onsuccess = () => { const rows = get.result || []; db.close(); resolve(rows); };
                get.onerror = () => { db.close(); reject(get.error); };
              };
              request.onerror = () => reject(request.error);
            });
          }
          return {
            issuedInvitations: records.invitations.map(item => ({kind:item.kind, prefix:String(item.invitation_id||"").slice(0,8), length:String(item.invitation_id||"").length})),
            inboxPending: records.pairwise_inbox_pending.map(item => ({inbox_seq:item.inbox_seq, sender_surrogate:item.sender_surrogate, sender_seq:item.sender_seq, transport_accepted:item.transport_accepted})),
            pairwiseMeta: records.pairwise_meta.map(item => ({key:item.key, value:typeof item.value==="string"?item.value:undefined}))
          };
        })(),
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

  async function createIndependentContext(label, { failContactSaveAfterRedeem = false, pauseAfterRedeem = false } = {}) {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 393, height: 852 },
      screen: { width: 393, height: 852 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true
    });
    const testOrigin = new URL(BASE_URL).origin;
    // The version manifest is generated by the production Pages workflow;
    // supply the same checked-out version in the local HTTPS test server.
    await context.route("**/version.json**", route => route.fulfill({
      status: 200, contentType: "application/json", body: JSON.stringify({ version: APP_VERSION })
    }));
    await context.grantPermissions(["microphone"], { origin: testOrigin });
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
    await context.addInitScript(({ label, failContactSaveAfterRedeem, pauseAfterRedeem }) => {
      // Keep the real application and real Supabase SDK. Only OneSignal is stubbed:
      // push delivery is not the call transport under test.
      const pushSubscription = {
        id: label === "A" ? "31ebe68c-faa7-4c2e-8363-5003c1556b97" : "6f2c44c8-c6a0-40b5-bd94-2b8bd1d200ee",
        optedIn: false,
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
          get: () => "denied"
        });
        window.Notification.requestPermission = async () => "denied";
      }

      if (failContactSaveAfterRedeem || pauseAfterRedeem) {
        window.__vlFailNextPairwiseContactWrite = false;
        window.__vlRedemptionCommitted = false;
        const nativeFetch = window.fetch.bind(window);
        window.fetch = async (...args) => {
          const input = args[0];
          const init = args[1] || {};
          const requestUrl = typeof input === "string" ? input : String(input?.url || "");
          let requestBody = null;
          let requestCopy = null;
          try {
            if (typeof init.body === "string") requestBody = JSON.parse(init.body);
            else if (input instanceof Request) requestCopy = input.clone();
          } catch {}
          const response = await nativeFetch(...args);
          if (requestUrl.includes("/functions/v1/redeem-pairwise-invitation") && response.ok) {
            try {
              if (!requestBody && requestCopy) requestBody = JSON.parse(await requestCopy.text());
            } catch {}
            if (requestBody && !requestBody.preview && !requestBody.revoke) {
              const payload = await response.clone().json().catch(() => null);
              if (payload?.ok === true && payload?.pair_created === true) {
                if (failContactSaveAfterRedeem) {
                  window.__vlFailNextPairwiseContactWrite = true;
                  console.log("[E2E fault injection] server redemption succeeded; next pairwise_contacts write will fail.");
                }
                if (pauseAfterRedeem) {
                  window.__vlRedemptionCommitted = true;
                  console.log("[E2E interruption] server redemption committed; holding response before it reaches app code.");
                  await new Promise(resolve => { window.__vlResumeRedemption = resolve; });
                }
              }
            }
          }
          return response;
        };
        if (failContactSaveAfterRedeem) {
          for (const method of ["put", "add"]) {
            const nativeWrite = IDBObjectStore.prototype[method];
            IDBObjectStore.prototype[method] = function(value, ...rest) {
              if (this.name === "pairwise_contacts" && window.__vlFailNextPairwiseContactWrite) {
                window.__vlFailNextPairwiseContactWrite = false;
                throw new DOMException("Injected IndexedDB write failure after successful server redemption", "UnknownError");
              }
              return nativeWrite.call(this, value, ...rest);
            };
          }
        }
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
              if (["READY", "CONNECTED", "WORKER_ERROR", "WORKER_DEBUG", "REALTIME_STATUS",
                   "PAIRWISE_RECOVERY_DONE", "STATUS", "CONVERSATION_REPOSITORY_RESULT", "RECOVERY_DONE"].includes(data.type)) {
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
    }, { label, failContactSaveAfterRedeem, pauseAfterRedeem });
    return context;
  }

  const contextA = await createIndependentContext("A");
  const contextB = await createIndependentContext("B");
  const userA = await bootUser(contextA, "User A", pageErrors, pages, temporaryUserIds);
  const userB = await bootUser(contextB, "User B", pageErrors, pages, temporaryUserIds);
  assert.notEqual(userA.userId, userB.userId,
    "The two browser contexts unexpectedly share one Supabase Auth identity.");

  // User A creates a real one-time invitation through the production UI and RPC.
  await userA.page.locator("#add-contact-fab").click();
  await userA.page.locator("#more-contacts-screen").waitFor({ state: "visible" });
  await userA.page.locator("#more-contacts-contact-name").fill("CI User B");
  await userA.page.locator("#more-contacts-create-invite").click();
  await userA.page.waitForFunction(() => {
    const value = document.querySelector("#invite-url")?.textContent?.trim() || "";
    const status = document.querySelector("#more-contacts-invitation-status")?.textContent?.trim() || "";
    const failed = /^(Приглашение не создано|Ошибка|Не удалось)/i.test(status);
    return (value.startsWith("https://") && value.includes("#invitation=")) || failed;
  }, null, { timeout: 15000 });
  const inviteStatus = await userA.page.locator("#more-contacts-invitation-status").textContent();
  const inviteUrlText = (await userA.page.locator("#invite-url").textContent()).trim();
  assert.ok(inviteUrlText.startsWith("https://") && inviteUrlText.includes("#invitation="),
    "Pairwise invitation creation failed in UI: " + (inviteStatus || "no URL or error status"));
  const invitationUrl = (await userA.page.locator("#invite-url").textContent()).trim();
  assert.ok(invitationUrl.startsWith(BASE_URL.replace(/\/$/, "")) || invitationUrl.startsWith("https://"),
    "User A invitation URL is malformed.");
  assert.equal(await readPairwiseContactSurrogate(userA.page), null,
    "The invitation owner must not create a pairwise contact before redemption.");
  await screenshot(userA.page, "01-invitation-created-user-a");
  console.log("PASS: User A created a one-time invitation; no contact exists before redemption.");

  // Critical navigation/reverse-invitation scenario:
  // A must be able to leave its own invitation screen, return to the home screen,
  // and then receive a contact when B creates an invitation that A redeems.
  await userA.page.locator("#invitation-screen-back").click();
  await userA.page.locator("#more-contacts-screen").waitFor({ state: "visible" });
  await userA.page.locator("#more-contacts-screen-back").click();
  await userA.page.locator("#more-contacts-screen").waitFor({ state: "hidden" });
  await screenshot(userA.page, "01b-user-a-returned-to-home");
  assert.equal(await readPairwiseContactSurrogate(userA.page), null,
    "A should still have no contact before B's invitation is redeemed.");

  await userB.page.locator("#add-contact-fab").click();
  await userB.page.locator("#more-contacts-screen").waitFor({ state: "visible" });
  await userB.page.locator("#more-contacts-contact-name").fill("CI User A");
  await userB.page.locator("#more-contacts-create-invite").click();
  await userB.page.waitForFunction(() => {
    const value = document.querySelector("#invite-url")?.textContent?.trim() || "";
    const status = document.querySelector("#more-contacts-invitation-status")?.textContent?.trim() || "";
    return (value.startsWith("https://") && value.includes("#invitation=")) ||
      /^(Приглашение не создано|Ошибка|Не удалось)/i.test(status);
  }, null, { timeout: 15000 });
  const reverseInviteUrl = (await userB.page.locator("#invite-url").textContent()).trim();
  assert.ok(reverseInviteUrl.startsWith("https://") && reverseInviteUrl.includes("#invitation="),
    "User B reverse invitation creation failed.");
  await screenshot(userB.page, "01c-reverse-invitation-created-user-b");
  await userB.page.locator("#invitation-screen-back").click();
  await userB.page.locator("#more-contacts-screen").waitFor({ state: "visible" });
  await userB.page.locator("#more-contacts-screen-back").click();
  await userB.page.locator("#more-contacts-screen").waitFor({ state: "hidden" });
  await screenshot(userB.page, "01d-user-b-returned-to-home");

  // A has not yet received B's encrypted contact-link message, so B's reverse
  // invitation is the first valid way for A to create this local contact.
  await userA.page.locator("#add-contact-fab").click();
  await userA.page.locator("#more-contacts-add-by-invitation").click();
  await userA.page.locator("#contact-package").fill(reverseInviteUrl);
  await userA.page.locator("#contact-invitation-details").waitFor({ state: "visible", timeout: 15000 });
  await userA.page.locator("#contact-name").fill("CI User B");
  await userA.page.locator("#response-display-name-section").waitFor({ state: "visible", timeout: 10000 });
  await userA.page.locator("#response-display-name").fill("Имя A для B");
  await screenshot(userA.page, "01e-reverse-redemption-form-user-a");
  await userA.page.waitForFunction(() => {
    const button = document.querySelector("#import-contact");
    const status = document.querySelector("#contact-name-status")?.textContent || "";
    return button && (!button.disabled || /Не удалось проверить имя контакта|Контакт с таким именем/i.test(status));
  }, null, { timeout: 15000 });
  assert.equal(await userA.page.locator("#import-contact").isDisabled(), false,
    "A could not redeem B's new invitation: " + (await userA.page.locator("#contact-name-status").textContent()));
  await userA.page.locator("#import-contact").click();
  await userA.page.waitForFunction(() => !(document.querySelector("#contact-package")?.value || ""), null, { timeout: 12000 });
  const reverseSurrogateA = await waitForPairwiseContact(userA.page, "A after redeeming B's invitation");
  const reverseSurrogateB = await waitForPairwiseContact(userB.page, "B after A redeemed B's invitation");
  const reverseRecordB = await readPairwiseContactRecord(userB.page, reverseSurrogateB);
  assert.equal(reverseRecordB?.display_name, "Имя A для B",
    "The invitation creator B must receive A's public display name after A redeems B's invitation.");
  assert.equal(await readPairwiseContactCount(userA.page), 1);
  assert.equal(await readPairwiseContactCount(userB.page), 1);
  await screenshot(userA.page, "01f-contact-arrived-user-a-after-reverse-redemption");
  await screenshot(userB.page, "01g-contact-arrived-user-b-after-reverse-redemption");
  console.log("PASS: A redeemed B's invitation and B received A's public display name.");

  // B now pastes A's already-redeemed invitation. Since this pair is already
  // saved locally, B must open its contact directly without showing the name form.
  await userB.page.locator("#add-contact-fab").click();
  await userB.page.locator("#more-contacts-add-by-invitation").click();
  await userB.page.locator("#contact-package").fill(invitationUrl);
  await userB.page.locator("#contact-screen").waitFor({ state: "visible", timeout: 15000 });
  await userB.page.waitForFunction(() => document.querySelector("#add-contact-screen")?.classList.contains("hidden"), null, { timeout: 10000 });
  assert.equal(await userB.page.locator("#contact-invitation-details").isVisible(), false,
    "An invitation for an already saved contact must not show the name-entry stage.");
  const surrogateA = reverseSurrogateA;
  const surrogateB = reverseSurrogateB;
  const inviterRecord = await readPairwiseContactRecord(userA.page, surrogateA);
  const redeemerRecord = await readPairwiseContactRecord(userB.page, surrogateB);
  assert.ok(inviterRecord && redeemerRecord,
    "Both sides must retain the established pair after the existing-contact lookup.");
  assert.equal(await readPairwiseContactCount(userA.page), 1,
    "Recognizing an existing invitation must not create a duplicate contact on A.");
  assert.equal(await readPairwiseContactCount(userB.page), 1,
    "Recognizing an existing invitation must not create a duplicate contact on B.");
  await screenshot(userA.page, "03-contact-received-user-a");
  await screenshot(userB.page, "04-contact-saved-user-b");
  console.log("PASS: existing invitation lookup opened the saved contact directly without a second redemption.");

  // The contact card is already open on B; open A's saved card if needed.
  if (!await userA.page.locator("#contact-screen").isVisible()) {
    await userA.page.locator(`.contact-list-item[data-peer="pairwise:${surrogateA}"]`).click();
  }
  if (!await userB.page.locator("#contact-screen").isVisible()) {
    await userB.page.locator(`.contact-list-item[data-peer="pairwise:${surrogateB}"]`).click();
  }
  await userA.page.locator("#contact-screen").waitFor({ state: "visible" });
  await userB.page.locator("#contact-screen").waitFor({ state: "visible" });
  await screenshot(userA.page, "05-contact-card-user-a");
  await screenshot(userB.page, "06-contact-card-user-b");

  // Verify encrypted messages in both directions through the active pairwise UI.
  const messageA = "CI pairwise A to B " + crypto.randomUUID();
  await userA.page.locator("#chat-message").fill(messageA);
  await userA.page.locator("#send-chat-message").click();
  await userA.page.waitForFunction(() => document.querySelector("#chat-message")?.value === "", null, { timeout: 10000 });
  await userB.page.waitForFunction(value => (document.querySelector("#chat-events")?.textContent || "").includes(value), messageA, { timeout: 10000 });
  const messageB = "CI pairwise B to A " + crypto.randomUUID();
  await userB.page.locator("#chat-message").fill(messageB);
  await userB.page.locator("#send-chat-message").click();
  await userB.page.waitForFunction(() => document.querySelector("#chat-message")?.value === "", null, { timeout: 10000 });
  await userA.page.waitForFunction(value => (document.querySelector("#chat-events")?.textContent || "").includes(value), messageB, { timeout: 10000 });
  console.log("PASS: bidirectional pairwise encrypted chat delivered through the active UI.");

  // The active pairwise sequence state is keyed only by each viewer's surrogate.
  const [sequenceA, sequenceB] = await Promise.all([
    readPairwiseSequenceState(userA.page, surrogateA),
    readPairwiseSequenceState(userB.page, surrogateB)
  ]);
  assert.ok(BigInt(sequenceA.outgoing) > 0n && BigInt(sequenceB.outgoing) > 0n,
    "Pairwise outgoing sequence counters did not advance in both directions.");

  // Assert that the other user's raw Auth UUID is absent from peer-facing pairwise stores.
  for (const [label, page, peerAuthId] of [["A", userA.page, userB.userId], ["B", userB.page, userA.userId]]) {
    const serialized = await page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open("voicelink-local-pairwise-v2", 1);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        const names = ["pairwise_contacts", "pairwise_conversation", "pairwise_call_history", "pairwise_outbox", "pairwise_sequence"];
        const records = {};
        for (const name of names) {
          records[name] = await new Promise((resolve, reject) => {
            const tx = db.transaction(name, "readonly");
            const request = tx.objectStore(name).getAll();
            request.onsuccess = () => resolve(request.result || []);
            request.onerror = () => reject(request.error);
          });
        }
        return JSON.stringify(records);
      } finally { db.close(); }
    });
    assert.equal(serialized.toLowerCase().includes(peerAuthId.toLowerCase()), false,
      label + " pairwise IndexedDB stores contain the peer's raw Auth UUID.");
  }
  console.log("PASS: pairwise IndexedDB stores contain no peer raw Auth UUID.");

  await userA.page.locator("#contact-screen-call").click();

  // The callee must receive the real durable Inbox hello before accepting.
  await userB.page.locator("#answer-incoming").waitFor({ state: "visible", timeout: 12000 });
  console.log("PASS: User B received User A's authenticated incoming-call event.");
  // Use the actual incoming-call UI at the compact 393px phone viewport.
  // Reproduce the exact old cascade for the baseline, then remove only that
  // override and capture the corrected rendering on the same live call screen.
  const legacyCaptionOverride = await userB.page.addStyleTag({ content:
    "@media (min-width:361px) and (max-width:420px) {" +
    ".call-screen-stage .contact-call-actions #dismiss-incoming.call-dismiss-action::after {" +
    "top:64px!important;font-size:10px!important;line-height:1.15!important;}}" });
  const beforeCaption = await userB.page.locator("#dismiss-incoming").evaluate(el =>
    getComputedStyle(el, "::after").top);
  assert.equal(beforeCaption, "64px", "pre-fix caption must reproduce the old upward offset");
  await screenshot(userB.page, "02-real-incoming-call-before-fix-user-b");
  await legacyCaptionOverride.evaluate(node => node.remove());
  const afterLayout = await userB.page.evaluate(() => {
    const ids = ["answer-incoming", "dismiss-incoming", "reject-incoming"];
    return ids.map(id => {
      const el = document.getElementById(id);
      const rect = el.getBoundingClientRect();
      const caption = getComputedStyle(el, "::after");
      return { id, width: rect.width, height: rect.height, captionTop: caption.top,
        captionFontSize: caption.fontSize, captionLineHeight: caption.lineHeight };
    });
  });
  const [answerLayout, dismissLayout, rejectLayout] = afterLayout;
  for (const item of afterLayout) {
    assert.ok(Math.abs(item.width - item.height) < 0.5,
      item.id + " must render as a circle, not an oval");
    assert.equal(item.width, answerLayout.width,
      item.id + " must share the same button diameter");
    assert.equal(item.height, answerLayout.height,
      item.id + " must share the same button height");
    assert.equal(item.captionTop, answerLayout.captionTop,
      item.id + " must share the same caption vertical position");
    assert.equal(item.captionFontSize, answerLayout.captionFontSize,
      item.id + " must share the same caption font size");
    assert.equal(item.captionLineHeight, answerLayout.captionLineHeight,
      item.id + " must share the same caption line-height");
  }
  await screenshot(userB.page, "03-real-incoming-call-after-fix-user-b");
  await userB.page.locator("#answer-incoming").click();

  // Both pages must construct real RTCPeerConnections and exchange SDP/ICE
  // over the actual encrypted Supabase Inbox signaling path.
  await Promise.all([
    userA.page.waitForFunction(() => (window.__vlPeerConnections || []).length > 0, null, { timeout: 10000 }),
    userB.page.waitForFunction(() => (window.__vlPeerConnections || []).length > 0, null, { timeout: 10000 })
  ]);
  await Promise.all([
    userA.page.waitForFunction(() => window.__vlPeerConnections.some(pc => pc.connectionState === "connected"), null, { timeout: 12000 }),
    userB.page.waitForFunction(() => window.__vlPeerConnections.some(pc => pc.connectionState === "connected"), null, { timeout: 12000 })
  ]);
  console.log("PASS: both real RTCPeerConnections reached connectionState=connected.");
  await screenshot(userA.page, "03-real-active-call-user-a");
  await screenshot(userB.page, "03-real-active-call-user-b");

  // Require actual bidirectional audio RTP, not merely a successful SDP exchange.
  async function waitForBidirectionalAudio(page, label) {
    const deadline = Date.now() + 20000;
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
      await page.waitForTimeout(150);
    }
    throw new Error(label + " did not produce bidirectional audio RTP within 20s; last snapshot=" + JSON.stringify(last));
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
    userA.page.waitForFunction(() => (window.__vlPeerConnections || []).every(pc => pc.connectionState === "closed"), null, { timeout: 10000 }),
    userB.page.waitForFunction(() => (window.__vlPeerConnections || []).every(pc => pc.connectionState === "closed"), null, { timeout: 10000 })
  ]);
  console.log("PASS: hangup propagated and both PeerConnections closed.");
  await screenshot(userA.page, "07-before-contact-deletion-user-a");
  await screenshot(userB.page, "08-before-contact-deletion-user-b");

  async function deleteContactFromUi(page, surrogate, label) {
    await page.locator("#contact-screen-menu summary").click();
    await page.locator("#open-contact-delete").click();
    await page.locator("#contact-delete-screen").waitFor({ state: "visible" });
    await screenshot(page, "delete-confirmation-" + label.toLowerCase());
    await page.locator("#confirm-delete-contact").click();
    await page.waitForFunction(async value => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open("voicelink-local-pairwise-v2", 1);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        return await new Promise((resolve, reject) => {
          const tx = db.transaction("pairwise_contacts", "readonly");
          const request = tx.objectStore("pairwise_contacts").get(value);
          request.onsuccess = () => resolve(!request.result);
          request.onerror = () => reject(request.error);
        });
      } finally { db.close(); }
    }, surrogate, { timeout: 12000 });
    await page.waitForFunction(value =>
      !document.querySelector('.contact-list-item[data-peer="pairwise:' + value + '"]'),
      surrogate, { timeout: 12000 });
    await screenshot(page, "after-contact-deletion-" + label.toLowerCase());
    console.log("PASS: " + label + " deleted the local contact and its list entry.");
  }

  // Deletion is deliberately one-sided first: the peer must not be notified or
  // have its own local contact removed as a side effect.
  await deleteContactFromUi(userA.page, surrogateA, "A");
  assert.ok(await readPairwiseContactRecord(userB.page, surrogateB),
    "Deleting the contact on A must not silently delete B's local contact.");
  await screenshot(userB.page, "09-peer-contact-remains-user-b");
  console.log("PASS: contact deletion on A did not remove the contact on B.");
  await deleteContactFromUi(userB.page, surrogateB, "B");
  assert.equal(await readPairwiseContactRecord(userA.page, surrogateA), null);
  assert.equal(await readPairwiseContactRecord(userB.page, surrogateB), null);
  console.log("PASS: both users independently deleted their local contact records.");
  await Promise.all([
    waitForContactDeletionOutboxDrain(userA.page, "User A"),
    waitForContactDeletionOutboxDrain(userB.page, "User B")
  ]);

  async function createFreshInvitation(page, contactName, previousUrl) {
    await page.locator("#add-contact-fab").click();
    await page.locator("#more-contacts-screen").waitFor({ state: "visible" });
    await page.locator("#more-contacts-contact-name").fill(contactName);
    await page.locator("#more-contacts-create-invite").click();
    await page.waitForFunction(previous => {
      const value = document.querySelector("#invite-url")?.textContent?.trim() || "";
      return value.startsWith("https://") && value.includes("#invitation=") && value !== previous;
    }, previousUrl, { timeout: 15000 });
    return (await page.locator("#invite-url").textContent()).trim();
  }

  async function redeemFreshInvitation(page, invitation, localName, publicName, label) {
    // The response-name field is intentionally hidden when a profile name exists.
    // Set the expected public name in the profile, then verify redemption reuses it.
    await page.locator("#profile-dock-button").click();
    await page.locator("#profile-screen").waitFor({ state: "visible" });
    await page.locator("#profile-display-name").fill(publicName);
    await page.locator("#profile-screen-back").click();
    await page.locator("#add-contact-fab").click();
    await page.locator("#more-contacts-add-by-invitation").click();
    await page.locator("#contact-package").fill(invitation);
    await page.locator("#contact-invitation-details").waitFor({ state: "visible", timeout: 10000 });
    await page.locator("#contact-name").fill(localName);
    const responseNameSection = page.locator("#response-display-name-section");
    if (await responseNameSection.isVisible()) {
      await page.locator("#response-display-name").fill(publicName);
    } else {
      assert.equal(await page.locator("#profile-display-name").inputValue(), publicName,
        label + " should reuse the saved profile name when the response-name field is hidden.");
    }
    await screenshot(page, "reinvite-form-" + label.toLowerCase());
    await page.waitForFunction(() => {
      const button = document.querySelector("#import-contact");
      const status = document.querySelector("#contact-name-status")?.textContent || "";
      return button && (!button.disabled || /Не удалось проверить имя контакта|Контакт с таким именем/i.test(status));
    }, null, { timeout: 15000 });
    assert.equal(await page.locator("#import-contact").isDisabled(), false,
      label + " import button remained disabled: " + (await page.locator("#contact-name-status").textContent()));
    await page.locator("#import-contact").click();
    await page.waitForFunction(() => (document.querySelector("#contact-package")?.value || "").trim() === "",
      null, { timeout: 12000 });
  }

  // Once both local contacts are deleted and both deletion Outboxes are drained,
  // a fresh invitation must create a new pair rather than revive stale local data.
  const invitationUrlAfterDelete = await createFreshInvitation(
    userB.page, "CI User A после удаления", invitationUrl
  );
  await screenshot(userB.page, "10-fresh-invitation-after-delete-user-b");
  await redeemFreshInvitation(
    userA.page, invitationUrlAfterDelete,
    "CI User B после удаления", "Имя A после удаления", "A"
  );
  const surrogateAAfterDelete = await waitForPairwiseContact(userA.page, "User A after re-invite");
  const surrogateBAfterDelete = await waitForPairwiseContact(userB.page, "User B after re-invite");
  for (const [label, page] of [["User A", userA.page], ["User B", userB.page]]) {
    assert.notEqual((await page.locator("#connection-indicator").textContent()).trim(), "Контакт удалён",
      label + " still displays the deleted-contact status after the pair was re-created.");
  }
  assert.notEqual(surrogateAAfterDelete, surrogateA,
    "A must receive a new directional surrogate after both sides deleted the old pair.");
  assert.notEqual(surrogateBAfterDelete, surrogateB,
    "B must receive a new directional surrogate after both sides deleted the old pair.");
  assert.equal((await readPairwiseContactRecord(userB.page, surrogateBAfterDelete))?.display_name,
    "Имя A после удаления",
    "The second redemption must propagate the new responder name.");
  assert.equal(await readPairwiseContactCount(userA.page), 1);
  assert.equal(await readPairwiseContactCount(userB.page), 1);
  await screenshot(userA.page, "11-contact-restored-user-a");
  await screenshot(userB.page, "12-contact-restored-user-b");
  console.log("PASS: a fresh invitation after both deletions created one new pair and propagated the new responder name.");

  // A further invitation for an already linked pair must resolve to the
  // existing contact instead of creating a duplicate.
  await userB.page.locator("#invitation-screen-back").click();
  await userB.page.locator("#more-contacts-screen-back").click();
  const repeatInvitationUrl = await createFreshInvitation(
    userB.page, "CI User A повторное приглашение", invitationUrlAfterDelete
  );
  await userA.page.locator("#contact-screen-back").click();
  await userA.page.locator("#add-contact-fab").click();
  await userA.page.locator("#more-contacts-add-by-invitation").click();
  await userA.page.locator("#contact-package").fill(repeatInvitationUrl);
  await userA.page.locator("#contact-screen").waitFor({ state: "visible", timeout: 15000 });
  assert.equal((await userA.page.locator("#contact-screen-name").textContent()).trim(),
    "CI User B после удаления",
    "A must be taken to the existing contact card for a repeat invitation.");
  assert.equal(await readPairwiseContactCount(userA.page), 1);
  assert.equal(await readPairwiseContactCount(userB.page), 1);
  await screenshot(userA.page, "13-repeat-invitation-opens-existing-contact-user-a");
  console.log("PASS: repeating an invitation for an existing pair opened its existing contact without a duplicate.");

  // Finally reload both independent contexts and verify the restored pair and
  // its public names survive a real browser restart boundary.
  await userB.page.locator("#invitation-screen-back").click();
  await userB.page.locator("#more-contacts-screen-back").click();
  await Promise.all([
    userA.page.reload({ waitUntil: "domcontentloaded" }),
    userB.page.reload({ waitUntil: "domcontentloaded" })
  ]);
  for (const [label, page] of [["User A", userA.page], ["User B", userB.page]]) {
    await page.waitForFunction(() => document.documentElement.dataset.voicelinkBooted === "true", null, { timeout: 12000 });
    await page.waitForFunction(() =>
      (window.__vlSharedWorkerEvents || []).some(event => event.type === "CONNECTED"),
      null, { timeout: 12000 });
  }
  await waitForPairwiseContact(userA.page, "User A after reload");
  await waitForPairwiseContact(userB.page, "User B after reload");
  assert.equal(await readPairwiseContactCount(userA.page), 1);
  assert.equal(await readPairwiseContactCount(userB.page), 1);
  assert.equal((await readPairwiseContactRecord(userA.page, surrogateAAfterDelete))?.display_name,
    "CI User B после удаления");
  assert.equal((await readPairwiseContactRecord(userB.page, surrogateBAfterDelete))?.display_name,
    "Имя A после удаления");
  await screenshot(userA.page, "14-reloaded-contact-list-user-a");
  await screenshot(userB.page, "15-reloaded-contact-list-user-b");
  console.log("PASS: both users retained exactly one restored contact with the expected names after reload.");
  // Fault-injected end-to-end reproduction of the production failure:
  // the first redemption commits the server pair, then IndexedDB rejects the
  // redeemer's local pairwise_contacts write. No PAIRWISE_CONTACT_LINKED row
  // can be sent. A second invite then resolves on the server but has no local
  // contact on the redeemer, so the real UI blocks the Add button.
  const contextC = await createIndependentContext("C");
  const contextD = await createIndependentContext("D", { failContactSaveAfterRedeem: true });
  const userC = await bootUser(contextC, "Fault creator C", pageErrors, pages, temporaryUserIds);
  const userD = await bootUser(contextD, "Fault redeemer D", pageErrors, pages, temporaryUserIds);
  assert.notEqual(userC.userId, userD.userId);

  async function createFaultScenarioInvitation(page, name, previousUrl = "") {
    await page.locator("#add-contact-fab").click();
    await page.locator("#more-contacts-screen").waitFor({ state: "visible" });
    await page.locator("#more-contacts-contact-name").fill(name);
    await page.locator("#more-contacts-create-invite").click();
    await page.waitForFunction(previous => {
      const value = document.querySelector("#invite-url")?.textContent?.trim() || "";
      return value.startsWith("https://") && value.includes("#invitation=") && value !== previous;
    }, previousUrl, { timeout: 15000 });
    return (await page.locator("#invite-url").textContent()).trim();
  }
  async function openFaultScenarioInvite(page, url, name) {
    await page.locator("#add-contact-fab").click();
    await page.locator("#more-contacts-add-by-invitation").click();
    await page.locator("#contact-package").fill(url);
    await page.locator("#contact-invitation-details").waitFor({ state: "visible", timeout: 15000 });
    await page.locator("#contact-name").fill(name);
  }

  const firstFaultInvite = await createFaultScenarioInvitation(userC.page, "Fault creator C");
  await userC.page.locator("#invitation-screen-back").click();
  await userC.page.locator("#more-contacts-screen-back").click();
  await openFaultScenarioInvite(userD.page, firstFaultInvite, "Fault creator C");
  await userD.page.waitForFunction(() => {
    const button = document.querySelector("#import-contact");
    return button && !button.disabled;
  }, null, { timeout: 15000 });
  await screenshot(userD.page, "fault-01-before-first-redemption");
  await userD.page.locator("#import-contact").click();
  await userD.page.waitForFunction(() =>
    (document.querySelector("#debug-log")?.textContent || "").includes("phase=save_local_contact failed"),
    null, { timeout: 15000 });
  assert.equal(await readPairwiseContactCount(userD.page), 0,
    "Fault injection must leave the redeemer without a local contact.");
  assert.equal(await readPairwiseContactCount(userC.page), 0,
    "Creator must not receive a contact without the encrypted link message.");

  const pairAfterFault = await db.query(
    "select user_a,user_b,user_a_surrogate_for_b,user_b_surrogate_for_a from private.pairwise_contacts where (user_a=$1::uuid and user_b=$2::uuid) or (user_a=$2::uuid and user_b=$1::uuid)",
    [userC.userId, userD.userId]
  );
  assert.equal(pairAfterFault.rowCount, 1,
    "The server pair must persist although the local IndexedDB write failed.");
  const inboxAfterFault = await db.query(
    "select count(*)::int as count from private.pairwise_inbox_messages where (sender_id=$1::uuid and recipient_id=$2::uuid) or (sender_id=$2::uuid and recipient_id=$1::uuid)",
    [userC.userId, userD.userId]
  );
  assert.equal(inboxAfterFault.rows[0].count, 0,
    "No PAIRWISE_CONTACT_LINKED message should exist after the local save failure.");
  const pairRow = pairAfterFault.rows[0];
  const redeemerSurrogate = pairRow.user_a === userD.userId
    ? pairRow.user_b_surrogate_for_a
    : pairRow.user_a_surrogate_for_b;
  console.log("REPRO STEP 1: server pair exists (" + redeemerSurrogate + "), redeemer local contact count=0, Inbox messages=0 after injected IndexedDB failure.");

  const secondFaultInvite = await createFaultScenarioInvitation(userC.page, "Fault creator C second invite", firstFaultInvite);
  await userC.page.locator("#invitation-screen-back").click();
  await userC.page.locator("#more-contacts-screen-back").click();
  await userD.page.locator("#add-contact-screen-back").click();
  await userD.page.locator("#contact-package").fill(secondFaultInvite);
  await userD.page.locator("#contact-invitation-details").waitFor({ state: "visible", timeout: 15000 });
  await userD.page.locator("#contact-name").fill("Fault creator C");
  await userD.page.waitForFunction(() => {
    const button = document.querySelector("#import-contact");
    return button && !button.disabled;
  }, null, { timeout: 15000 });
  await screenshot(userD.page, "recovery-01-indexeddb-write-failure-retry-ready");
  await userD.page.locator("#import-contact").click();
  await userD.page.waitForFunction(() =>
    (document.querySelector("#contact-package")?.value || "").trim() === "" &&
    document.querySelectorAll(".contact-list-item[data-peer]").length === 1,
    null, { timeout: 20000 });
  const recoveredAfterWriteFailure = await readPairwiseContactRecord(userD.page, redeemerSurrogate);
  assert.ok(recoveredAfterWriteFailure,
    "Second invitation must reconstruct the local contact after the injected IndexedDB failure.");
  assert.equal(await readPairwiseContactCount(userD.page), 1);
  const recoveryAddress = await db.query(
    "select peer_id,sender_surrogate from private.resolve_pairwise_contact_v1($1::uuid,$2::text)",
    [userD.userId, recoveredAfterWriteFailure.contact_surrogate]
  );
  assert.equal(recoveryAddress.rowCount, 1,
    "The recovered contact surrogate must still resolve to the original server pair.");
  assert.equal(recoveryAddress.rows[0].peer_id, userC.userId);
  const recoveredPairInbox = await db.query(
    "select count(*)::int as count from private.pairwise_inbox_messages where (sender_id=$1::uuid and recipient_id=$2::uuid) or (sender_id=$2::uuid and recipient_id=$1::uuid)",
    [userC.userId, userD.userId]
  );
  assert.ok(recoveredPairInbox.rows[0].count >= 1,
    "Recovery must send the normal encrypted PAIRWISE_CONTACT_LINKED message.");
  const creatorSurrogateAfterWriteFailure = await waitForPairwiseContact(userC.page,
    "Fault creator C after local-save recovery");
  assert.equal(await readPairwiseContactCount(userC.page), 1,
    "The invitation creator must reconstruct its local contact after decrypting the recovery link.");
  assert.equal((await readPairwiseContactRecord(userC.page, creatorSurrogateAfterWriteFailure))?.display_name,
    "Fault creator C second invite");
  await screenshot(userD.page, "recovery-02-indexeddb-write-failure-recovered");
  console.log("PASS: after an injected local IndexedDB write failure, a second invitation restored the local contact and sent the normal encrypted link message.");
  // Reproduce the same split transaction through a real page interruption:
  // hold the successful redemption response after the database commit, close
  // the redeemer page before application code can persist the local contact,
  // reopen the same browser context, and retry with a second invitation.
  const contextE = await createIndependentContext("E");
  const contextF = await createIndependentContext("F", { pauseAfterRedeem: true });
  const userE = await bootUser(contextE, "Interrupted creator E", pageErrors, pages, temporaryUserIds);
  const userF = await bootUser(contextF, "Interrupted redeemer F", pageErrors, pages, temporaryUserIds);
  const firstInterruptedInvite = await createFaultScenarioInvitation(userE.page, "Interrupted creator E");
  await userE.page.locator("#invitation-screen-back").click();
  await userE.page.locator("#more-contacts-screen-back").click();
  await openFaultScenarioInvite(userF.page, firstInterruptedInvite, "Interrupted creator E");
  await userF.page.waitForFunction(() => {
    const button = document.querySelector("#import-contact");
    return button && !button.disabled;
  }, null, { timeout: 15000 });
  await userF.page.locator("#import-contact").click();
  await userF.page.waitForFunction(() => window.__vlRedemptionCommitted === true, null, { timeout: 15000 });
  assert.equal(await readPairwiseContactCount(userF.page), 0,
    "The page must still have no local contact while the redemption response is held.");
  const interruptedPair = await db.query(
    "select user_a,user_b,user_a_surrogate_for_b,user_b_surrogate_for_a from private.pairwise_contacts where (user_a=$1::uuid and user_b=$2::uuid) or (user_a=$2::uuid and user_b=$1::uuid)",
    [userE.userId, userF.userId]
  );
  assert.equal(interruptedPair.rowCount, 1,
    "Server redemption must already be committed before the page is closed.");
  const interruptedInbox = await db.query(
    "select count(*)::int as count from private.pairwise_inbox_messages where (sender_id=$1::uuid and recipient_id=$2::uuid) or (sender_id=$2::uuid and recipient_id=$1::uuid)",
    [userE.userId, userF.userId]
  );
  assert.equal(interruptedInbox.rows[0].count, 0,
    "No link message can be sent while the application has not received the redemption response.");
  await userF.page.close();
  for (let index = pageErrors.length - 1; index >= 0; index--) {
    if ((pageErrors[index].startsWith("F context requestfailed:") || pageErrors[index].startsWith("Interrupted redeemer F")) && pageErrors[index].includes("ERR_ABORTED")) {
      pageErrors.splice(index, 1);
    }
  }
  const userFReloaded = await bootUser(contextF, "Interrupted redeemer F reopened", pageErrors, pages, temporaryUserIds);
  assert.equal(userFReloaded.userId, userF.userId,
    "Reopened browser context must retain the same Supabase Auth identity.");
  assert.equal(await readPairwiseContactCount(userFReloaded.page), 0,
    "Reopened browser context must still have no local pairwise contact.");

  const secondInterruptedInvite = await createFaultScenarioInvitation(userE.page, "Interrupted creator E second invite", firstInterruptedInvite);
  await userE.page.locator("#invitation-screen-back").click();
  await userE.page.locator("#more-contacts-screen-back").click();
  await openFaultScenarioInvite(userFReloaded.page, secondInterruptedInvite, "Interrupted creator E");
  await userFReloaded.page.waitForFunction(() =>
    document.querySelector("#import-contact") && !document.querySelector("#import-contact").disabled,
    null, { timeout: 15000 });
  await userFReloaded.page.locator("#import-contact").click();
  await userFReloaded.page.waitForFunction(() =>
    (document.querySelector("#contact-package")?.value || "").trim() === "" &&
    document.querySelectorAll(".contact-list-item[data-peer]").length === 1,
    null, { timeout: 20000 });
  const interruptedRecoveredContact = await readPairwiseContactRecord(userFReloaded.page,
    interruptedPair.rows[0].user_a === userFReloaded.userId
      ? interruptedPair.rows[0].user_b_surrogate_for_a
      : interruptedPair.rows[0].user_a_surrogate_for_b);
  assert.ok(interruptedRecoveredContact,
    "A second invitation must restore the local contact after the page was interrupted before the first redemption response.");
  assert.equal(await readPairwiseContactCount(userFReloaded.page), 1);
  const interruptedRecoveryAddress = await db.query(
    "select peer_id,sender_surrogate from private.resolve_pairwise_contact_v1($1::uuid,$2::text)",
    [userF.userId, interruptedRecoveredContact.contact_surrogate]
  );
  assert.equal(interruptedRecoveryAddress.rowCount, 1,
    "The contact restored after page interruption must resolve to the original server pair.");
  assert.equal(interruptedRecoveryAddress.rows[0].peer_id, userE.userId);
  const interruptedInboxAfterRetry = await db.query(
    "select count(*)::int as count from private.pairwise_inbox_messages where (sender_id=$1::uuid and recipient_id=$2::uuid) or (sender_id=$2::uuid and recipient_id=$1::uuid)",
    [userE.userId, userF.userId]
  );
  assert.ok(interruptedInboxAfterRetry.rows[0].count >= 1,
    "Recovery after page interruption must send the normal encrypted contact-link message.");
  const creatorSurrogateAfterInterruption = await waitForPairwiseContact(userE.page,
    "Interrupted creator E after recovery");
  assert.equal(await readPairwiseContactCount(userE.page), 1,
    "The invitation creator must reconstruct its local contact after the interrupted redemption is retried.");
  assert.equal((await readPairwiseContactRecord(userE.page, creatorSurrogateAfterInterruption))?.display_name,
    "Interrupted creator E second invite");
  await screenshot(userFReloaded.page, "recovery-03-page-interruption-restored-local-contact");
  console.log("PASS: after closing the page between server commit and response, reopening and redeeming a second invitation restored the local contact and sent the normal encrypted link message.");
  console.log("ALL TWO-USER VOICELINK INVITATION, DELETION, RE-INVITATION, REPEAT-INVITATION AND CALL E2E CHECKS PASSED.");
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
