import assert from "node:assert/strict";
import { chromium } from "playwright";
import { setTimeout as delay } from "node:timers/promises";

const baseURL = process.env.VOICELINK_BASE_URL || "http://127.0.0.1:4173/";
const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({ serviceWorkers: "block" });
  let inboxFixture = null;
  await context.route("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm", route =>
    route.fulfill({
      status: 200, contentType: "application/javascript",
      body: `
        export function createClient() {
          const realtime = { setAuth: async () => {} };
          return {
            realtime,
            channel() {
              return {
                on() { return this; },
                subscribe(callback) { setTimeout(() => callback("SUBSCRIBED"), 0); return this; }
              };
            },
            rpc: async () => ({ data: null, error: null })
          };
        }
      `
    })
  );
  await context.route("https://lcmccpecmtnqknthtijl.supabase.co/rest/v1/messages**", async route => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(inboxFixture ? [inboxFixture] : []) });
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.stack || error.message));
  await page.goto(new URL("tests/sharedworker-inbox-harness.html", baseURL).href, { waitUntil: "load" });
  await page.waitForFunction(() => window.__harnessReady === true);
  inboxFixture = await page.evaluate(() => window.__inboxFixture);
  await page.evaluate(() => { window.__harness.connectTab(); });
  await page.waitForFunction(() => window.__harness.getTabState()[0]?.connected === true);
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
  );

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
  assert.deepEqual(pageErrors, []);
  console.log("PASS: real SharedWorker decrypted and persisted Inbox delivery receipt; both cursors stayed at 0 until replacement tab ACK; failover committed sender sequence and recipient cursor exactly once.");
  await context.close();
} finally {
  await browser.close();
}
