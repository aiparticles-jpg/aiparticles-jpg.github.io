import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import { chromium } from "playwright";

const PROJECT_REF = "lcmccpecmtnqknthtijl";
const SUPABASE_ORIGIN = `https://${PROJECT_REF}.supabase.co`;
const PAGE_URL = process.env.VOICELINK_PAIRWISE_URL ||
  "https://aiparticles-jpg.github.io/pairwise-v1-test.html";
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY;
const SUPABASE_DB_URL = process.env.SUPABASE_DB_URL;

assert.equal(new URL(SUPABASE_URL || "https://invalid.example").origin, SUPABASE_ORIGIN,
  "SUPABASE_URL must point to the VoiceLink production project.");
assert.ok(SUPABASE_PUBLISHABLE_KEY?.startsWith("sb_publishable_"),
  "SUPABASE_PUBLISHABLE_KEY is missing or invalid.");
const dbUrl = new URL(SUPABASE_DB_URL || "postgres://invalid");
assert.ok(["postgres:", "postgresql:"].includes(dbUrl.protocol), "SUPABASE_DB_URL is invalid.");
assert.ok(dbUrl.hostname.endsWith(".pooler.supabase.com"), "SUPABASE_DB_URL must use the Supabase session pooler.");
assert.equal(decodeURIComponent(dbUrl.username), "postgres." + PROJECT_REF,
  "SUPABASE_DB_URL points to another project.");
assert.equal(dbUrl.port, "5432", "SUPABASE_DB_URL must use port 5432.");

const db = new Client({
  connectionString: SUPABASE_DB_URL,
  ssl: { rejectUnauthorized: false },
  connectionTimeoutMillis: 15000
});
const users = [];
const contexts = [];
const profileDirs = [];
const failures = [];

function addPageDiagnostics(page, label) {
  page.on("pageerror", error => failures.push(label + " pageerror: " + (error.stack || error.message)));
  page.on("console", message => {
    if (message.type() === "error" && !/OneSignal|PushManager|push service|server responded with a status of 404/i.test(message.text())) {
      failures.push(label + " console: " + message.text());
    }
  });
  page.on("requestfailed", request => {
    if (/signal-backend-9tai|supabase\.co|onesignal|jsdelivr/i.test(request.url())) {
      failures.push(label + " requestfailed: " + request.url() + " :: " + (request.failure()?.errorText || "unknown"));
    }
  });
  page.on("response", response => {
    if (/onesignal/i.test(response.url()) && response.status() >= 400) {
      failures.push(label + " OneSignal HTTP " + response.status() + ": " + response.url());
    }
  });
}

async function createUser(label) {
  // A non-persistent BrowserContext is incognito in Chromium; Push API is disabled there.
  // Each participant therefore gets a separate real on-disk browser profile.
  const profileDir = await mkdtemp(join(tmpdir(), "voicelink-push-" + label.toLowerCase() + "-"));
  profileDirs.push(profileDir);
  const context = await chromium.launchPersistentContext(profileDir, {
    headless: false,
    ignoreHTTPSErrors: true,
    serviceWorkers: "allow",
    permissions: ["notifications"],
    args: [
      "--disable-background-timer-throttling",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding"
    ]
  });
  contexts.push(context);
  await context.grantPermissions(["notifications"], { origin: new URL(PAGE_URL).origin });
  const page = await context.newPage();
  addPageDiagnostics(page, label);
  await page.addInitScript(() => { window.__vlOneSignalInitTimeoutMs = 30000; });
  await page.goto(PAGE_URL, { waitUntil: "domcontentloaded", timeout: 20000 });
  await context.grantPermissions(["notifications"], { origin: new URL(PAGE_URL).origin });
  const permission = await page.evaluate(() => Notification.permission);
  assert.equal(permission, "granted", label + " browser notification permission is " + permission);
  await page.waitForFunction(() => !!navigator.serviceWorker && !!navigator.serviceWorker.ready,
    null, { timeout: 20000 });
  await page.waitForFunction(() =>
    /анонимная сессия готова/i.test(document.querySelector("#identity")?.textContent || ""),
    null, { timeout: 20000 });
  const userId = await page.evaluate(() => {
    const raw = localStorage.getItem("voicelink-supabase-auth-v1");
    try { return JSON.parse(raw || "null")?.user?.id?.toLowerCase() || null; }
    catch { return null; }
  });
  assert.match(userId || "", /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    label + " has no anonymous Supabase Auth user.");
  users.push(userId);
  console.log(`PASS ${label}: independent anonymous session ${userId.slice(0, 8)}…`);
  return { context, page, userId };
}

async function enableDevice(user, label) {
  await user.page.locator("#enable-push").click();
  await user.page.waitForFunction(() => {
    const status = document.querySelector("#status")?.textContent || "";
    return /Push-разрешение готово.*одноразовый зашифрованный обмен|^Ошибка:/i.test(status);
  }, null, { timeout: 45000 });
  const status = await user.page.locator("#status").innerText();
  assert.match(status, /Push-разрешение готово.*одноразовый зашифрованный обмен/i,
    label + " could not register device: " + status);
  console.log(`PASS ${label}: OneSignal push permission is enabled; Subscription ID is exchanged only through the one-time encrypted pairwise bootstrap.`);
}

async function refreshAndWait(user, label) {
  await user.page.locator("#refresh-contacts").click();
  await user.page.waitForFunction(() => /Обновлено локально:/i.test(
    document.querySelector("#status")?.textContent || ""), null, { timeout: 20000 });
  await user.page.waitForFunction(() => {
    const button = [...document.querySelectorAll("#contacts button")]
      .find(item => item.textContent.includes("Отправить тестовый push"));
    return !!button && !button.disabled;
  }, null, { timeout: 20000 });
  console.log(`PASS ${label}: pairwise contact and directional encrypted permission loaded.`);
}

async function sendAndAssertSuppressed(sender, receiver, direction) {
  const send = sender.page.locator("#contacts button").filter({hasText:"Отправить тестовый push"}).first();
  const previousStatus = await sender.page.locator("#status").innerText();
  const previousCallId = previousStatus.match(/call_id:\s*([0-9a-f-]{36})/i)?.[1] || null;
  await send.click();
  await sender.page.waitForFunction(previous => {
    const status = document.querySelector("#status")?.textContent || "";
    const next = status.match(/call_id:\s*([0-9a-f-]{36})/i)?.[1] || null;
    return /Тестовый push отправлен/i.test(status) && !!next && next !== previous;
  }, previousCallId, {timeout:20000});
  const status = await sender.page.locator("#status").innerText();
  const callId = status.match(/call_id:\s*([0-9a-f-]{36})/i)?.[1];
  assert.ok(callId, direction + ": no call_id");
  await receiver.page.waitForFunction(async id => {
    const db = await new Promise((resolve,reject) => {const r=indexedDB.open("voicelink-push-events-v1",2);r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains("events"))r.result.createObjectStore("events",{autoIncrement:true})};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
    try {
      const events = await new Promise((resolve,reject) => {const r=db.transaction("events","readonly").objectStore("events").getAll();r.onsuccess=()=>resolve(r.result||[]);r.onerror=()=>reject(r.error)});
      return events.some(item => {try {const p=typeof item.payload==="string"?JSON.parse(item.payload):item.payload;let d=p?.custom?.a||p?.data||p?.additionalData||{};if(typeof d==="string"){try{d=JSON.parse(d)}catch{return false}}return d.call_id===id}catch{return false}});
    } finally {db.close()}
  }, callId, {timeout:30000});
  await receiver.page.waitForTimeout(300);
  const notifications = await receiver.page.evaluate(async()=> (await navigator.serviceWorker.ready).getNotifications().then(items=>items.length));
  assert.equal(notifications,0,direction+": deleted local contact displayed a notification");
  console.log(`PASS ${direction}: Service Worker persisted ${callId}; local-contact gate suppressed display.`);
}
async function deleteLocalPairwiseContact(user,label) {
  const card=user.page.locator("#contacts .contact").first();
  const meta=await card.locator(".muted").innerText();
  const suffix=meta.match(/Surrogate …([0-9a-f]{8})/i)?.[1];
  assert.ok(suffix,label+": missing surrogate before delete");
  await card.locator("button").filter({hasText:"Удалить локально"}).click();
  await user.page.waitForFunction(()=>/Пока нет локальных pairwise-контактов/i.test(document.querySelector("#contacts")?.textContent||""),null,{timeout:10000});
  return suffix;
}
async function refreshAndAssertSameContact(user,label,suffix) {
  await user.page.locator("#refresh-contacts").click();
  await user.page.waitForFunction(()=>/Обновлено локально:/i.test(document.querySelector("#status")?.textContent||""),null,{timeout:20000});
  await user.page.waitForFunction(()=>[...document.querySelectorAll("#contacts button")].some(b=>b.textContent.includes("Отправить тестовый push")&&!b.disabled),null,{timeout:20000});
  const meta=await user.page.locator("#contacts .contact .muted").first().innerText();
  assert.ok(meta.includes("Surrogate …"+suffix),label+": surrogate changed after refresh: "+meta);
  console.log(`PASS ${label}: refresh restored stable surrogate …${suffix} and permission.`);
}
async function sendAndAssert(sender, receiver, direction) {
  const send = sender.page.locator("#contacts button").filter({ hasText: "Отправить тестовый push" }).first();
  const previousStatus = await sender.page.locator("#status").innerText();
  const previousCallId = previousStatus.match(/call_id:\s*([0-9a-f-]{36})/i)?.[1] || null;
  await send.click();
  await sender.page.waitForFunction(previous => {
    const status = document.querySelector("#status")?.textContent || "";
    const next = status.match(/call_id:\s*([0-9a-f-]{36})/i)?.[1] || null;
    return /Тестовый push отправлен/i.test(status) && !!next && next !== previous;
  }, previousCallId, { timeout: 20000 });
  const senderStatus = await sender.page.locator("#status").innerText();
  const callId = senderStatus.match(/call_id:\s*([0-9a-f-]{36})/i)?.[1];
  assert.ok(callId, direction + ": sender did not expose the unique test call_id.");
  await receiver.page.waitForFunction(async id => {
    const db = await new Promise((resolve,reject) => {const r=indexedDB.open("voicelink-push-events-v1",2);r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains("events"))r.result.createObjectStore("events",{autoIncrement:true})};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
    try {
      const events = await new Promise((resolve,reject) => {const r=db.transaction("events","readonly").objectStore("events").getAll();r.onsuccess=()=>resolve(r.result||[]);r.onerror=()=>reject(r.error)});
      return events.some(item => {
        try {
          const p=typeof item.payload==="string"?JSON.parse(item.payload):item.payload;
          const candidates=[p?.custom?.a,p?.data,p?.additionalData,p?.notification?.data];
          return candidates.some(value=>{
            if(typeof value==="string"){try{value=JSON.parse(value)}catch{return false}}
            return value?.call_id===id && value?.event==="new_message";
          });
        } catch { return false; }
      });
    } finally { db.close(); }
  }, callId, { timeout: 20000 });
  await receiver.page.waitForFunction(id => {
    const status = document.querySelector("#status")?.textContent || "";
    return status.includes(id) && /PUSH ПОЛУЧЕН Service Worker/i.test(status);
  }, callId, { timeout: 15000 });
  const notifications = await receiver.page.evaluate(async()=> (await navigator.serviceWorker.ready).getNotifications().then(items=>items.length));
  assert.equal(notifications,0,direction+": test page notification suppression failed.");
  const receiverStatus = await receiver.page.locator("#status").innerText();
  assert.ok(receiverStatus.includes(callId), direction + ": receiver page did not reflect the Service Worker receipt.");
  assert.match(receiverStatus, /PUSH ПОЛУЧЕН Service Worker/i);
  console.log(`PASS ${direction}: Service Worker persisted and surfaced call_id ${callId}; notification was suppressed by the ordinary callback.`);
}

try {
  await db.connect();
  const userA = await createUser("A");
  const userB = await createUser("B");
  await Promise.all([enableDevice(userA, "A"), enableDevice(userB, "B")]);

  await userA.page.locator("#create-invite").click();
  await userA.page.waitForFunction(() => !!document.querySelector("#invite-result a[href]"),
    null, { timeout: 20000 });
  const invitationUrl = await userA.page.locator("#invite-result a[href]").getAttribute("href");
  assert.ok(invitationUrl, "Pairwise invitation URL was not created.");
  const parsedInvite = new URL(invitationUrl);
  assert.equal(parsedInvite.origin, new URL(PAGE_URL).origin, "Invitation URL has unexpected origin.");
  assert.ok(new URLSearchParams(parsedInvite.hash.slice(1)).has("contact"), "Invitation URL has no pairwise contact package.");
  console.log("PASS: A created a pairwise invitation package.");

  // Keep B in the already-registered page; parse the exact invitation URL
  // through the same input path without repeating device registration on reload.
  await userB.page.locator("#invite-input").fill(invitationUrl);
  await userB.page.locator("#redeem-invite").click();
  await userB.page.waitForFunction(() => /входящее Push-разрешение сохранено/i.test(
    document.querySelector("#status")?.textContent || ""), null, { timeout: 20000 });
  console.log("PASS: B redeemed invitation; both directional push permissions were issued.");

  await Promise.all([refreshAndWait(userA, "A"), refreshAndWait(userB, "B")]);

  // A has not received B's Subscription ID yet. A's first ordinary pairwise
  // message carries the service-encrypted bootstrap envelope, without a push.
  await userA.page.locator("#contacts button").filter({hasText:"Отправить тестовый push"}).first().click();
  await userA.page.waitForFunction(() => /Первое pairwise-сообщение с зашифрованным Push ID отправлено/i.test(
    document.querySelector("#status")?.textContent || ""), null, { timeout: 20000 });
  await refreshAndWait(userB, "B after A reverse-bootstrap message");

  // B already has A's capability from invitation redemption. B sends its own
  // Subscription ID in the first pairwise message and sends a real push to A.
  await sendAndAssert(userB, userA, "B → A");
  await refreshAndWait(userA, "A after B reverse-bootstrap message");
  await sendAndAssert(userA, userB, "A → B after reverse bootstrap");

  const bSurrogate = await deleteLocalPairwiseContact(userB, "B");
  await sendAndAssertSuppressed(userA, userB, "A → B after B deleted A locally");
  await refreshAndAssertSameContact(userB, "B", bSurrogate);

  assert.deepEqual(failures, [], "Browser contexts reported unexpected runtime errors.");
  console.log("ALL PAIRWISE PUSH RECEIPT E2E CHECKS PASSED: first-message reverse bootstrap, bidirectional delivery, local-delete suppression, and stable contact refresh.");
} catch (error) {
  for (const [index, context] of contexts.entries()) {
    try {
      const pages = context.pages();
      for (const page of pages) {
        try {
          console.error("Browser diagnostic", index, await page.evaluate(async () => ({
            status: document.querySelector("#status")?.textContent || "",
            identity: document.querySelector("#identity")?.textContent || "",
            device: document.querySelector("#device")?.textContent || "",
            readyState: document.readyState,
            serviceWorkerController: !!navigator.serviceWorker?.controller,
            registrations: await navigator.serviceWorker?.getRegistrations().then(items => items.map(item => ({
              scope: item.scope,
              active: item.active?.state || null,
              scriptURL: item.active?.scriptURL || null
            }))).catch(error => [{ error: String(error) }]),
            oneSignalResources: performance.getEntriesByType("resource")
              .filter(item => /onesignal/i.test(item.name))
              .map(item => ({ name: item.name, duration: item.duration, transferSize: item.transferSize })),
            oneSignalInitTrace: window.__vlOneSignalInitTrace || [],
            oneSignalGlobalType: typeof window.OneSignal,
            oneSignalInitType: typeof window.OneSignal?.init,
            oneSignalDeferredType: typeof window.OneSignalDeferred,
            oneSignalDeferredLength: Array.isArray(window.OneSignalDeferred) ? window.OneSignalDeferred.length : null,
            pushAckCount: Array.isArray(window.__vlPushAcks) ? window.__vlPushAcks.length : null,
            pushAcks: Array.isArray(window.__vlPushAcks) ? window.__vlPushAcks.slice(-5) : null

          })).catch(error => ({ diagnosticError: String(error) })));
        } catch {}
      }
    } catch {}
  }
  if (failures.length) console.error("Browser failures:\n" + failures.join("\n"));
  throw error;
} finally {
  for (const context of contexts) await context.close().catch(() => {});
  for (const profileDir of profileDirs) await rm(profileDir, { recursive: true, force: true }).catch(() => {});
  if (users.length) {
    const cleanup = await db.query("delete from auth.users where id = any($1::uuid[])", [users]);
    console.log("Cleanup: removed", cleanup.rowCount, "temporary anonymous Auth users.");
  }
  await db.end().catch(() => {});
}
