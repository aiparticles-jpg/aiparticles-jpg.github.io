import assert from "node:assert/strict";
import { chromium } from "playwright";
import { setTimeout as delay } from "node:timers/promises";
import { readFile, writeFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const baseURL = process.env.VOICELINK_BASE_URL || "http://127.0.0.1:4173/";
const workerMode = process.env.VOICELINK_WORKER_MODE === "dedicated" ? "dedicated" : "shared";
const runtimeSource = await readFile(new URL("../js/sharedworker-inbox-runtime.js", import.meta.url), "utf8");
const sdkImport = 'import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm";';
if (!runtimeSource.includes(sdkImport)) throw new Error("Inbox Worker Supabase SDK import marker not found");
let testWorkerSource = runtimeSource.replace(/from "\.\//g, 'from "../js/');
testWorkerSource = testWorkerSource.replace(sdkImport, 'import { createClient } from "./sharedworker-supabase-client-mock.mjs";');
const fetchMock = [
  "const __nativeFetch = globalThis.fetch.bind(globalThis);",
  "globalThis.fetch = async (input, init = {}) => {",
  "  const requestUrl = input instanceof Request ? input.url : input instanceof URL ? input.href : String(input);",
  "  const url = new URL(requestUrl, self.location.href);",
  "  if (url.origin === \"https://lcmccpecmtnqknthtijl.supabase.co\" && url.pathname === \"/rest/v1/messages\") {",
  "    return new Response(\"[]\", { status: 200, headers: { \"content-type\": \"application/json\" } });",
  "  }",
  "  return __nativeFetch(input, init);",
  "};"
].join("\n");
const insertionPoint = testWorkerSource.indexOf("const INSTANCE_ID");
if (insertionPoint < 0) throw new Error("SharedWorker runtime insertion point not found");
testWorkerSource = testWorkerSource.slice(0, insertionPoint) + fetchMock + "\n" + testWorkerSource.slice(insertionPoint);
const generatedCorePath = fileURLToPath(new URL("./pairwise-inbox-runtime-core.startup.generated.mjs", import.meta.url));
const generatedSharedPath = fileURLToPath(new URL("./sharedworker-inbox-runtime.startup.generated.mjs", import.meta.url));
const generatedDedicatedPath = fileURLToPath(new URL("./dedicatedworker-inbox-runtime.startup.generated.mjs", import.meta.url));
await writeFile(generatedCorePath, testWorkerSource, "utf8");
await writeFile(generatedSharedPath,
  'import { attachInboxPort } from "./pairwise-inbox-runtime-core.startup.generated.mjs";\nself.onconnect = event => attachInboxPort(event.ports[0]);\n',
  "utf8");
await writeFile(generatedDedicatedPath,
  'import { attachInboxPort } from "./pairwise-inbox-runtime-core.startup.generated.mjs";\nattachInboxPort(self);\n',
  "utf8");
const userId = "11111111-1111-4111-8111-111111111111";
const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
const now = Math.floor(Date.now() / 1000);
const accessToken = [
  encode({ alg: "HS256", typ: "JWT" }),
  encode({ aud: "authenticated", role: "authenticated", sub: userId, iat: now, exp: now + 3600 })
].join(".") + ".ci-mock-signature";

const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({
    permissions: [],
    serviceWorkers: "block"
  });
  // Do not let the CI-only unsigned JWT reach the production Supabase Realtime
  // websocket. page.route() does not intercept WebSocket handshakes.
  await context.routeWebSocket("**/*", socket => {
    socket.close({ code: 1000, reason: "CI Realtime isolated" });
  });
  const page = await context.newPage();
  const pageErrors = [];
  const consoleMessages = [];
  page.on("pageerror", error => pageErrors.push(error.stack || error.message));
  page.on("console", message => consoleMessages.push(message.text()));

  // Keep CI deterministic and avoid creating disposable anonymous users in production.
  await page.route("https://lcmccpecmtnqknthtijl.supabase.co/auth/v1/signup**", async route => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        access_token: accessToken,
        token_type: "bearer",
        expires_in: 3600,
        expires_at: now + 3600,
        refresh_token: "ci-mock-refresh-token",
        user: {
          id: userId,
          aud: "authenticated",
          role: "authenticated",
          email: "",
          is_anonymous: true,
          app_metadata: { provider: "anonymous", providers: ["anonymous"] },
          user_metadata: {},
          created_at: new Date().toISOString()
        }
      })
    });
  });
  // The smoke test uses a deliberately unsigned synthetic JWT. Keep all database
  // RPCs isolated too; only the page/SharedWorker startup handshake is under test.
  await page.route("https://lcmccpecmtnqknthtijl.supabase.co/rest/v1/rpc/**", async route => {
    const url = new URL(route.request().url());
    const name = url.pathname.split("/").pop();
    if (name === "get_pairwise_contacts_v2") {
      await route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
  });
  await page.route("https://lcmccpecmtnqknthtijl.supabase.co/realtime/**", route => route.abort());

  await page.addInitScript(({ mode }) => {
    window.__voiceLinkWorkerCreated = false;
    window.__voiceLinkWorkerConnected = false;
    window.__voiceLinkWorkerReady = false;
    window.__voiceLinkWorkerStatus = null;
    window.__voiceLinkWorkerError = null;
    window.__voiceLinkWorkerMessages = [];
    const trackEndpoint = endpoint => {
      endpoint.addEventListener("messageerror", () => { window.__voiceLinkWorkerError = "messageerror"; });
      endpoint.addEventListener("message", event => {
        if (event.data?.type === "READY") window.__voiceLinkWorkerReady = true;
        else if (event.data?.type === "WORKER_ERROR") window.__voiceLinkWorkerError = event.data.message || "worker reported an error";
        else if (event.data?.type === "WORKER_DEBUG") window.__voiceLinkWorkerMessages.push(event.data.message || "worker debug");
        else if (event.data?.type === "CONNECTED") {
          window.__voiceLinkWorkerConnected = true;
          endpoint.postMessage({ type: "STATUS" });
        } else if (event.data?.type === "STATUS") window.__voiceLinkWorkerStatus = event.data.snapshot || null;
      });
      return endpoint;
    };
    if (mode === "shared") {
      const NativeSharedWorker = window.SharedWorker;
      if (typeof NativeSharedWorker !== "function") throw new Error("Chromium SharedWorker unavailable in shared-mode smoke");
      function TrackedSharedWorker(...args) {
        const requestedUrl = new URL(args[0], window.location.href);
        if (!requestedUrl.pathname.endsWith("/js/sharedworker-inbox-entry.js")) return new NativeSharedWorker(...args);
        const workerUrl = new URL("/tests/sharedworker-inbox-runtime.startup.generated.mjs", window.location.href).href;
        const nativeWorker = new NativeSharedWorker(workerUrl, args[1] || { name: "voicelink-pairwise-inbox-v2", type: "module" });
        window.__voiceLinkWorkerCreated = true;
        nativeWorker.addEventListener("error", event => { window.__voiceLinkWorkerError = event.message || "worker error"; });
        return { port: trackEndpoint(nativeWorker.port), nativeWorker };
      }
      TrackedSharedWorker.prototype = NativeSharedWorker.prototype;
      Object.setPrototypeOf(TrackedSharedWorker, NativeSharedWorker);
      window.SharedWorker = TrackedSharedWorker;
    } else {
      Object.defineProperty(window, "SharedWorker", { configurable: true, value: undefined });
      const NativeWorker = window.Worker;
      function TrackedWorker(...args) {
        const requestedUrl = new URL(args[0], window.location.href);
        if (!requestedUrl.pathname.endsWith("/js/dedicatedworker-inbox-runtime.js")) return new NativeWorker(...args);
        const workerUrl = new URL("/tests/dedicatedworker-inbox-runtime.startup.generated.mjs", window.location.href).href;
        const nativeWorker = new NativeWorker(workerUrl, args[1] || { type: "module" });
        window.__voiceLinkWorkerCreated = true;
        nativeWorker.addEventListener("error", event => { window.__voiceLinkWorkerError = event.message || "worker error"; });
        return trackEndpoint(nativeWorker);
      }
      TrackedWorker.prototype = NativeWorker.prototype;
      Object.setPrototypeOf(TrackedWorker, NativeWorker);
      window.Worker = TrackedWorker;
    }
  }, { mode: workerMode });



  await page.goto(baseURL, { waitUntil: "domcontentloaded", timeout: 30000 });
  try {
    await page.waitForFunction(
      () => document.documentElement.dataset.voicelinkBooted === "true",
      { timeout: 45000 }
    );
  } catch (error) {
    const diagnostics = await page.evaluate(() => ({
      booted: document.documentElement.dataset.voicelinkBooted || null,
      title: document.title,
      startupFailureVisible: !!document.querySelector("#vl-startup-failure") &&
        getComputedStyle(document.querySelector("#vl-startup-failure")).display !== "none",
      startupFailureText: document.querySelector("#vl-startup-failure")?.textContent?.slice(0, 1200) || "",
      bodyText: document.body?.innerText?.slice(0, 1800) || "",
      debugLog: document.querySelector("#debug-log")?.textContent || null,
      serviceWorkerStatus: document.querySelector("#service-worker-status")?.textContent || null,
      supabaseStatus: document.querySelector("#supabase-status")?.textContent || null
    }));
    throw new Error("VoiceLink startup did not complete: " + JSON.stringify({
      diagnostics, pageErrors, consoleMessages, timeout: error.message
    }));
  }

  const startupFailure = await page.locator("#vl-startup-failure").isVisible();
  const startupFailureDetails = startupFailure ? await page.locator("#vl-startup-failure").innerText() : "";
  assert.equal(startupFailure, false, "VoiceLink displayed its startup-failure screen: " + startupFailureDetails);
  assert.equal(await page.title(), "Voice Link — голосовой звонок");
  assert.equal(await page.locator("#contacts-list").count(), 1);
  try {
    await page.waitForFunction(
      () => window.__voiceLinkWorkerConnected === true,
      { timeout: 30000 }
    );
  } catch (error) {
    const diagnostics = await page.evaluate(() => ({
      created: window.__voiceLinkWorkerCreated,
      ready: window.__voiceLinkWorkerReady,
      connected: window.__voiceLinkWorkerConnected,
      status: window.__voiceLinkWorkerStatus,
      workerError: window.__voiceLinkWorkerError,
      workerMessages: window.__voiceLinkWorkerMessages,
      bodyText: document.body?.innerText?.slice(0, 1600) || "",
      debugLog: document.querySelector("#debug-log")?.textContent || null,
      serviceWorkerStatus: document.querySelector("#service-worker-status")?.textContent || null,
      supabaseStatus: document.querySelector("#supabase-status")?.textContent || null,
      appScripts: performance.getEntriesByType("resource").map(item => item.name).filter(name => /app\.js|bootstrap\.js/.test(name))
    }));
    throw new Error("Inbox Worker handshake did not complete: " + JSON.stringify({
      diagnostics, pageErrors, consoleMessages, timeout: error.message
    }));
  }
  assert.equal(await page.evaluate(() => window.__voiceLinkWorkerCreated), true,
    "The app did not construct its SharedWorker");
  await page.waitForFunction(
    () => window.__voiceLinkWorkerStatus !== null,
    { timeout: 10000 }
  );
  const workerStatus = await page.evaluate(() => window.__voiceLinkWorkerStatus);
  assert.equal(workerStatus.connectedTabs, 1, "Inbox Worker did not register exactly one connected page");
  assert.equal(workerStatus.identityPresent, true, "Inbox Worker did not accept the page-owned Auth identity");
  assert.equal(workerStatus.clientPresent, true, "Inbox Worker did not initialize its Supabase client");

  await page.locator("#diagnostic-dock-button").click();
  await page.waitForFunction(() => {
    const status = document.querySelector("#diagnostic-pqc-status")?.textContent || "";
    return status && !status.includes("Проверяем возможности");
  }, { timeout: 15000 });
  const pqcDiagnostics = await page.locator("#diagnostic-pqc-details .diagnostic-contact-stat").count();
  assert.equal(pqcDiagnostics, 8, "PQC diagnostics did not render all eight capability rows");
  const pqcRows = await page.locator("#diagnostic-pqc-details").innerText();
  assert.match(pqcRows, /ML-KEM-768/);
  assert.match(pqcRows, /FN-DSA-1024/);
  assert.match(pqcRows, /ML-DSA-87/);
  assert.match(pqcRows, /AES-256-GCM/);
  assert.match(pqcRows, /HKDF-SHA-256/);
  assert.match(pqcRows, /SHA-256/);
  assert.match(pqcRows, /генератор случайных чисел/i);
  assert.match(pqcRows, /TLS/);
  console.log("PQC capability report in Chromium:\\n" + pqcRows);
  assert.deepEqual(pageErrors, [], "Browser reported uncaught JavaScript errors");

  // Give delayed startup tasks and rejected module promises a chance to surface.
  await delay(1500);
  assert.deepEqual(pageErrors, [], "Browser reported a delayed uncaught JavaScript error");
  console.log("PASS: VoiceLink booted in Chromium; Inbox Worker CONNECTED and STATUS round-trip succeeded; no uncaught page errors.");
  await context.close();
} finally {
  await browser.close();
  await Promise.all([rm(generatedCorePath, { force: true }), rm(generatedSharedPath, { force: true }), rm(generatedDedicatedPath, { force: true })]);
}
