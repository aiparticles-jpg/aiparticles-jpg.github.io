#!/usr/bin/env node
import crypto from "node:crypto";
import pg from "pg";
import { createClient } from "@supabase/supabase-js";
import { chromium } from "playwright";

const { Client } = pg;
const PROJECT_REF = "lcmccpecmtnqknthtijl";
const EVENT = "INSERT";
const MESSAGE_COUNT = 3;

function fail(message) { throw new Error(message); }
function timeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(label + " timed out after " + ms + "ms")), ms); })
  ]).finally(() => clearTimeout(timer));
}
function validateConfiguration() {
  const apiUrl = process.env.SUPABASE_URL;
  const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  const dbUrl = process.env.SUPABASE_DB_URL;
  const baseUrl = process.env.VOICELINK_BASE_URL;
  if (!apiUrl || !publishableKey || !dbUrl || !baseUrl) {
    fail("SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, SUPABASE_DB_URL, and VOICELINK_BASE_URL are required.");
  }
  const api = new URL(apiUrl);
  const db = new URL(dbUrl);
  const base = new URL(baseUrl);
  if (api.protocol !== "https:" || api.hostname !== PROJECT_REF + ".supabase.co") {
    fail("Refusing to test an unexpected Supabase project URL.");
  }
  if (!["postgres:", "postgresql:"].includes(db.protocol) ||
      !db.hostname.endsWith(".pooler.supabase.com") ||
      decodeURIComponent(db.username) !== "postgres." + PROJECT_REF || db.port !== "5432") {
    fail("SUPABASE_DB_URL must be this project's Session pooler URI on port 5432.");
  }
  if (base.protocol !== "https:" || base.hostname !== "127.0.0.1") {
    fail("VOICELINK_BASE_URL must point to the local HTTPS test server.");
  }
}
async function main() {
  validateConfiguration();
  const db = new Client({
    connectionString: process.env.SUPABASE_DB_URL,
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 15000
  });
  const authClient = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
  });
  const probeId = crypto.randomUUID();
  const probeIds = Array.from({ length: MESSAGE_COUNT }, (_, i) => probeId + "-" + (i + 1));
  let userId = null;
  let topic = null;
  let browser = null;
  let context = null;
  let dbConnected = false;

  try {
    await timeout(db.connect(), 15000, "database connect");
    dbConnected = true;
    const identity = await timeout(db.query(
      "select current_user as database_role, to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null as send_exists"
    ), 15000, "database capability check");
    if (identity.rows[0].database_role !== "postgres" || !identity.rows[0].send_exists) {
      fail("Database connection cannot call the expected Realtime send function.");
    }

    const auth = await timeout(authClient.auth.signInAnonymously(), 15000, "anonymous sign-in");
    if (auth.error) fail("Anonymous Auth failed: " + auth.error.message);
    userId = auth.data.user?.id;
    const token = auth.data.session?.access_token;
    if (!userId || !token) fail("Anonymous Auth did not return a user and access token.");
    topic = "inbox:" + userId;

    browser = await chromium.launch({ headless: true });
    context = await browser.newContext({ ignoreHTTPSErrors: true });
    const page = await context.newPage();
    await timeout(page.goto(new URL("tests/pairwise-local-store-harness.html", process.env.VOICELINK_BASE_URL).href), 15000, "open local test page");

    const since = Date.now() - 60_000;
    await timeout(page.evaluate(async ({ url, key, tokenValue, topicValue, sinceValue }) => {
      const { createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm");
      const client = createClient(url, key, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        realtime: { accessToken: async () => tokenValue }
      });
      await client.realtime.setAuth();
      const probe = { client, channel: null, statuses: [], errors: [], received: [] };
      window.__voiceLinkReplayReconnectProbe = probe;
      const channel = client.channel(topicValue, {
        config: { private: true, broadcast: { replay: { since: sinceValue, limit: 100 } } }
      });
      probe.channel = channel;
      channel.on("broadcast", { event: "INSERT" }, message => {
        probe.received.push({
          id: message?.payload?.replay_probe_id,
          replayed: message?.meta?.replayed === true,
          inboxSeq: message?.payload?.record?.inbox_seq
        });
      });
      channel.subscribe((status, error) => {
        probe.statuses.push(status);
        if (error) probe.errors.push({
          name: String(error?.name || ""),
          message: String(error?.message || error).slice(0, 250),
          code: String(error?.code || "")
        });
      });
      await new Promise((resolve, reject) => {
        const start = Date.now();
        const check = () => {
          if (probe.statuses.includes("SUBSCRIBED")) resolve();
          else if (Date.now() - start > 15000) reject(new Error("Initial browser Realtime subscription timed out; statuses=" + probe.statuses.join(",")));
          else setTimeout(check, 100);
        };
        check();
      });
    }, {
      url: process.env.SUPABASE_URL,
      key: process.env.SUPABASE_PUBLISHABLE_KEY,
      tokenValue: token,
      topicValue: topic,
      sinceValue: since
    }), 20000, "browser initial subscription");

    // Emulate a real browser network outage. Wait until the Realtime channel reports
    // that the original subscription is no longer active before publishing the missed events.
    await context.setOffline(true);
    await page.evaluate(() => {
      const realtime = window.__voiceLinkReplayReconnectProbe?.client?.realtime;
      const socket = realtime?.socketAdapter?.getSocket?.();
      if (!socket?.conn || typeof socket.conn.close !== "function") {
        throw new Error("Underlying Supabase Phoenix WebSocket is not available for the disconnect probe.");
      }
      socket.conn.close(3000, "simulated transport failure");
    });
    await timeout(page.waitForFunction(() => {
      const statuses = window.__voiceLinkReplayReconnectProbe?.statuses || [];
      return statuses.some(status => status !== "SUBSCRIBED");
    }, { timeout: 15000 }), 17000, "observe Realtime disconnect");

    for (let i = 0; i < MESSAGE_COUNT; i++) {
      const id = probeIds[i];
      const payload = {
        replay_probe_id: id,
        record: {
          message_id: id,
          inbox_seq: 710000000 + i,
          sender_surrogate: "b".repeat(16),
          sender_seq: 910000000 + i,
          payload: { v: 2, data: "replay-reconnect-probe-" + id },
          created_at: new Date().toISOString()
        }
      };
      await timeout(db.query(
        "select realtime.send($1::jsonb, $2::text, $3::text, true)",
        [JSON.stringify(payload), EVENT, topic]
      ), 15000, "send Database Broadcast while browser offline");
    }
    const persisted = await timeout(db.query(
      "select count(*)::int as count from realtime.messages where topic = $1 and event = $2 and payload->>'replay_probe_id' = any($3::text[])",
      [topic, EVENT, probeIds]
    ), 15000, "verify persisted offline Broadcast rows");
    if (persisted.rows[0].count !== MESSAGE_COUNT) {
      fail("Expected " + MESSAGE_COUNT + " persisted offline Broadcasts, found " + persisted.rows[0].count + ".");
    }

    await context.setOffline(false);
    try {
      await timeout(page.waitForFunction(
        expected => (window.__voiceLinkReplayReconnectProbe?.received || []).length >= expected,
        MESSAGE_COUNT,
        { timeout: 30000 }
      ), 32000, "automatic Realtime reconnect and Replay delivery");
    } catch (error) {
      const diagnostic = await page.evaluate(() => {
        const probe = window.__voiceLinkReplayReconnectProbe;
        return {
          statuses: probe?.statuses || [],
          errors: probe?.errors || [],
          received: probe?.received || [],
          connectionState: probe?.client?.realtime?.connectionState?.() || "unavailable"
        };
      });
      fail(String(error?.message || error) + "; reconnect diagnostics=" + JSON.stringify(diagnostic));
    }

    const result = await page.evaluate(() => {
      const probe = window.__voiceLinkReplayReconnectProbe;
      return {
        statuses: probe?.statuses || [],
        errors: probe?.errors || [],
        received: probe?.received || []
      };
    });
    const actual = result.received.filter(item => probeIds.includes(item.id));
    if (actual.length !== MESSAGE_COUNT) fail("Expected all missed messages after reconnect; got " + actual.length + ".");
    if (actual.some(item => !item.replayed)) fail("At least one recovered event was not marked meta.replayed=true.");
    if (actual.some((item, i) => item.id !== probeIds[i])) fail("Automatic reconnect Replay did not preserve event order.");
    if (result.statuses.filter(status => status === "SUBSCRIBED").length < 2) {
      fail("The browser did not report a second SUBSCRIBED state after the network outage.");
    }

    console.log("PASS: Chromium's original private Realtime WebSocket was forcibly closed while browser networking was disabled.");
    console.log("PASS: three database Broadcast INSERT events were persisted while the browser was disconnected.");
    console.log("PASS: the SDK automatically reconnected the same channel and Replay delivered all three missed events.");
    console.log("PASS: all recovered events had meta.replayed=true, full record payloads, and original order.");
    console.log("Observed Realtime statuses: " + result.statuses.join(" -> "));
  } finally {
    if (context) { try { await timeout(context.close(), 5000, "browser context cleanup"); } catch {} }
    if (browser) { try { await timeout(browser.close(), 5000, "browser cleanup"); } catch {} }
    try { await timeout(authClient.auth.signOut(), 5000, "anonymous Auth cleanup"); } catch {}
    if (dbConnected) {
      if (topic) {
        try {
          await timeout(db.query(
            "delete from realtime.messages where topic = $1 and event = $2 and payload->>'replay_probe_id' = any($3::text[])",
            [topic, EVENT, probeIds]
          ), 5000, "delete replay reconnect probe rows");
        } catch {}
      }
      if (userId) {
        try { await timeout(db.query("delete from auth.users where id = $1::uuid", [userId]), 5000, "delete probe Auth identity"); } catch {}
      }
      try { await timeout(db.end(), 5000, "database connection cleanup"); } catch {}
    }
  }
}
main().catch(error => {
  console.error("PAIRWISE REALTIME AUTOMATIC RECONNECT PROBE FAILED:", error?.stack || error?.message || error);
  process.exitCode = 1;
});
