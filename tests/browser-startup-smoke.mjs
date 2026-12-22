import assert from "node:assert/strict";
import { chromium } from "playwright";
import { setTimeout as delay } from "node:timers/promises";
import { readFile, writeFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const baseURL = process.env.VOICELINK_BASE_URL || "http://127.0.0.1:4173/";
const runtimeSource = await readFile(new URL("../js/sharedworker-inbox-runtime.js", import.meta.url), "utf8");
const sdkImport = 'import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm";';
if (!runtimeSource.includes(sdkImport)) throw new Error("SharedWorker Supabase SDK import marker not found");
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
const generatedWorkerPath = fileURLToPath(new URL("./sharedworker-inbox-runtime.startup.generated.mjs", import.meta.url));
await writeFile(generatedWorkerPath, testWorkerSource, "utf8");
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

  await page.addInitScript(() => {
    const NativeSharedWorker = window.SharedWorker;
    if (typeof NativeSharedWorker !== "function") return;
    window.__voiceLinkSharedWorkerCreated = false;
    window.__voiceLinkSharedWorkerConnected = false;
    window.__voiceLinkSharedWorkerReady = false;
    window.__voiceLinkSharedWorkerStatus = null;
    window.__voiceLinkSharedWorkerError = null;
    window.__voiceLinkSharedWorkerMessages = [];
    function TrackedSharedWorker(...args) {
      const requestedUrl = new URL(args[0], window.location.href);
      if (!requestedUrl.pathname.endsWith("/js/sharedworker-inbox-runtime.js")) {
        return new NativeSharedWorker(...args);
      }
      const workerUrl = new URL("/tests/sharedworker-inbox-runtime.startup.generated.mjs", window.location.href).href;
      const nativeWorker = new NativeSharedWorker(workerUrl, args[1] || { name: "voicelink-pairwise-inbox-v2", type: "module" });
      window.__voiceLinkSharedWorkerCreated = true;
      nativeWorker.addEventListener("error", event => { window.__voiceLinkSharedWorkerError = event.message || "worker error"; });
      const trackedPort = nativeWorker.port;
      trackedPort.addEventListener("messageerror", () => { window.__voiceLinkSharedWorkerError = "port messageerror"; });
      trackedPort.addEventListener("message", event => {
        if (event.data?.type === "READY") {
          window.__voiceLinkSharedWorkerReady = true;
        } else if (event.data?.type === "WORKER_ERROR") {
          window.__voiceLinkSharedWorkerError = event.data.message || "worker reported an error";
        } else if (event.data?.type === "WORKER_DEBUG") {
          window.__voiceLinkSharedWorkerMessages.push(event.data.message || "worker debug");

        } else if (event.data?.type === "CONNECTED") {
          window.__voiceLinkSharedWorkerConnected = true;
          // Exercise the actual page-to-Worker request/response path after handshake.
          trackedPort.postMessage({ type: "STATUS" });
        } else if (event.data?.type === "STATUS") {
          window.__voiceLinkSharedWorkerStatus = event.data.snapshot || null;
        }
      });
      return { port: trackedPort, nativeWorker };
    }
    TrackedSharedWorker.prototype = NativeSharedWorker.prototype;
    Object.setPrototypeOf(TrackedSharedWorker, NativeSharedWorker);
    window.SharedWorker = TrackedSharedWorker;
  });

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
  if (startupFailure) {
    const diagnostics = await page.evaluate(() => ({
      text: document.querySelector("#vl-startup-failure")?.textContent?.slice(0, 1800) || "",
      debugLog: document.querySelector("#debug-log")?.textContent || null,
      bodyText: document.body?.innerText?.slice(0, 1800) || ""
    }));
    console.log("STARTUP_FAILURE_DIAGNOSTICS", JSON.stringify({ diagnostics, pageErrors, consoleMessages }));
  }
  assert.equal(startupFailure, false, "VoiceLink displayed its startup-failure screen");
  assert.equal(await page.title(), "Voice Link — голосовой звонок");
  assert.equal(await page.locator("#contacts-list").count(), 1);
  try {
    await page.waitForFunction(
      () => window.__voiceLinkSharedWorkerConnected === true,
      { timeout: 30000 }
    );
  } catch (error) {
    const diagnostics = await page.evaluate(() => ({
      created: window.__voiceLinkSharedWorkerCreated,
      ready: window.__voiceLinkSharedWorkerReady,
      connected: window.__voiceLinkSharedWorkerConnected,
      status: window.__voiceLinkSharedWorkerStatus,
      workerError: window.__voiceLinkSharedWorkerError,
      workerMessages: window.__voiceLinkSharedWorkerMessages,
      bodyText: document.body?.innerText?.slice(0, 1600) || "",
      debugLog: document.querySelector("#debug-log")?.textContent || null,
      serviceWorkerStatus: document.querySelector("#service-worker-status")?.textContent || null,
      supabaseStatus: document.querySelector("#supabase-status")?.textContent || null,
      appScripts: performance.getEntriesByType("resource").map(item => item.name).filter(name => /app\.js|bootstrap\.js/.test(name))
    }));
    throw new Error("SharedWorker handshake did not complete: " + JSON.stringify({
      diagnostics, pageErrors, consoleMessages, timeout: error.message
    }));
  }
  assert.equal(await page.evaluate(() => window.__voiceLinkSharedWorkerCreated), true,
    "The app did not construct its SharedWorker");
  await page.waitForFunction(
    () => window.__voiceLinkSharedWorkerStatus !== null,
    { timeout: 10000 }
  );
  const workerStatus = await page.evaluate(() => window.__voiceLinkSharedWorkerStatus);
  assert.equal(workerStatus.connectedTabs, 1, "SharedWorker did not register exactly one connected page");
  assert.equal(workerStatus.identityPresent, true, "SharedWorker did not accept the page-owned Auth identity");
  assert.equal(workerStatus.clientPresent, true, "SharedWorker did not initialize its Supabase client");
  assert.deepEqual(pageErrors, [], "Browser reported uncaught JavaScript errors");

  // Give delayed startup tasks and rejected module promises a chance to surface.
  await delay(1500);
  assert.deepEqual(pageErrors, [], "Browser reported a delayed uncaught JavaScript error");
  console.log("PASS: VoiceLink booted in Chromium; SharedWorker CONNECTED and STATUS round-trip succeeded; no uncaught page errors.");
  await context.close();
} finally {
  await browser.close();
  await rm(generatedWorkerPath, { force: true });
}
