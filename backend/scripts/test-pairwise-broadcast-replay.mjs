#!/usr/bin/env node
import crypto from "node:crypto";
import pg from "pg";
import { createClient } from "@supabase/supabase-js";

const { Client } = pg;
const PROJECT_REF = "lcmccpecmtnqknthtijl";
const EVENT = "INSERT";
const MESSAGE_COUNT = 3;

function fail(message) { throw new Error(message); }
function timeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(label + " timed out after " + ms + "ms")), ms);
    })
  ]).finally(() => clearTimeout(timer));
}
function validateConfiguration() {
  const apiUrl = process.env.SUPABASE_URL;
  const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  const dbUrl = process.env.SUPABASE_DB_URL;
  if (!apiUrl || !publishableKey || !dbUrl) {
    fail("SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, and SUPABASE_DB_URL are required.");
  }
  const api = new URL(apiUrl);
  const db = new URL(dbUrl);
  if (api.protocol !== "https:" || api.hostname !== PROJECT_REF + ".supabase.co") {
    fail("Refusing to test an unexpected Supabase project URL.");
  }
  if (!["postgres:", "postgresql:"].includes(db.protocol) ||
      !db.hostname.endsWith(".pooler.supabase.com") ||
      decodeURIComponent(db.username) !== "postgres." + PROJECT_REF ||
      db.port !== "5432") {
    fail("SUPABASE_DB_URL must be this project's Session pooler URI on port 5432.");
  }
}
function waitForStatus(channel, expected, timeoutMs, label) {
  return timeout(new Promise(resolve => {
    let done = false;
    channel.subscribe((status, error) => {
      if (done) return;
      if (expected.includes(status) || status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        done = true;
        resolve({ status, error });
      }
    });
  }), timeoutMs, label);
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  validateConfiguration();
  const db = new Client({
    connectionString: process.env.SUPABASE_DB_URL,
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 15000
  });
  const supabase = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_PUBLISHABLE_KEY,
    { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }
  );

  const probeId = crypto.randomUUID();
  const probeIds = Array.from({ length: MESSAGE_COUNT }, (_, i) => probeId + "-" + (i + 1));
  let userId = null;
  let topic = null;
  let initialChannel = null;
  let replayChannel = null;
  let dbConnected = false;
  try {
    await timeout(db.connect(), 15000, "database connect");
    dbConnected = true;
    const identity = await db.query(
      "select current_user as database_role, to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null as send_exists"
    );
    if (identity.rows[0].database_role !== "postgres" || !identity.rows[0].send_exists) {
      fail("Database connection cannot call the expected Realtime send function.");
    }

    const auth = await timeout(supabase.auth.signInAnonymously(), 15000, "anonymous sign-in");
    if (auth.error) fail("Anonymous Auth failed: " + auth.error.message);
    userId = auth.data.user?.id;
    const token = auth.data.session?.access_token;
    if (!userId || !token) fail("Anonymous Auth did not return a user and access token.");
    await timeout(supabase.realtime.setAuth(token), 10000, "Realtime auth");
    topic = "inbox:" + userId;

    // Establish the authenticated private subscription, then deliberately leave it.
    initialChannel = supabase.channel(topic, { config: { private: true } });
    initialChannel.on("broadcast", { event: EVENT }, () => {});
    const initial = await waitForStatus(initialChannel, ["SUBSCRIBED"], 15000, "initial private subscription");
    if (initial.status !== "SUBSCRIBED") {
      fail("Initial private subscription failed: " + initial.status + " " + String(initial.error?.message || ""));
    }
    await supabase.removeChannel(initialChannel);
    initialChannel = null;

    // The lower bound is fixed before the database broadcasts are written.
    const since = Date.now() - 60_000;
    for (let i = 0; i < MESSAGE_COUNT; i++) {
      const id = probeIds[i];
      const record = {
        message_id: id,
        inbox_seq: 700000000 + i,
        sender_surrogate: "a".repeat(16),
        sender_seq: 900000000 + i,
        payload: { v: 2, data: "replay-probe-" + id },
        created_at: new Date().toISOString()
      };
      const payload = { record, replay_probe_id: id };
      await timeout(db.query(
        "select realtime.send($1::jsonb, $2::text, $3::text, true)",
        [JSON.stringify(payload), EVENT, topic]
      ), 15000, "database Broadcast send");
    }

    const persisted = await timeout(db.query(
      "select count(*)::int as count from realtime.messages where topic = $1 and event = $2 and payload->>'replay_probe_id' = any($3::text[])",
      [topic, EVENT, probeIds]
    ), 15000, "verify persisted Broadcast rows");
    if (persisted.rows[0].count !== MESSAGE_COUNT) {
      fail("Expected " + MESSAGE_COUNT + " persisted Database Broadcast rows, found " + persisted.rows[0].count + ".");
    }

    const replayed = new Map();
    let resolveAll;
    const allReceived = new Promise(resolve => { resolveAll = resolve; });
    replayChannel = supabase.channel(topic, {
      config: { private: true, broadcast: { replay: { since, limit: 100 } } }
    });
    replayChannel.on("broadcast", { event: EVENT }, message => {
      const id = message?.payload?.replay_probe_id;
      if (probeIds.includes(id)) {
        replayed.set(id, {
          replayed: message?.meta?.replayed === true,
          hasRecord: !!message?.payload?.record?.message_id,
          inboxSeq: message?.payload?.record?.inbox_seq
        });
        if (replayed.size === MESSAGE_COUNT) resolveAll();
      }
    });
    const replayStatus = await waitForStatus(replayChannel, ["SUBSCRIBED"], 15000, "private Replay subscription");
    if (replayStatus.status !== "SUBSCRIBED") {
      fail("Replay subscription failed: " + replayStatus.status + " " + String(replayStatus.error?.message || ""));
    }
    await timeout(allReceived, 12000, "receiving persisted Broadcast Replay messages");

    const ordered = [...replayed.keys()];
    if (ordered.some((id, i) => id !== probeIds[i])) {
      fail("Replay did not return the three Broadcasts in their original order: " + ordered.join(", "));
    }
    for (const id of probeIds) {
      const item = replayed.get(id);
      if (!item?.replayed || !item?.hasRecord) {
        fail("Replay metadata or full record payload was missing for " + id + ".");
      }
    }

    console.log("PASS: Database Broadcast rows were persisted while the recipient was unsubscribed.");
    console.log("PASS: a later private-channel join with broadcast.replay returned all " + MESSAGE_COUNT + " missed INSERT events.");
    console.log("PASS: every event was marked meta.replayed=true and retained the complete record payload.");
    console.log("PASS: Replay returned events in their original order.");
    console.log("NOTE: this probe verifies later channel join/replay. Browser-managed automatic WebSocket reconnect is a separate lifecycle test.");
  } finally {
    if (initialChannel) { try { await timeout(supabase.removeChannel(initialChannel), 5000, "initial channel cleanup"); } catch {} }
    if (replayChannel) { try { await timeout(supabase.removeChannel(replayChannel), 5000, "replay channel cleanup"); } catch {} }
    try { supabase.realtime.disconnect(); } catch {}
    try { await timeout(supabase.auth.signOut(), 5000, "anonymous Auth cleanup"); } catch {}
    if (dbConnected) {
      if (topic) {
        try {
          await timeout(db.query(
            "delete from realtime.messages where topic = $1 and event = $2 and payload->>'replay_probe_id' = any($3::text[])",
            [topic, EVENT, probeIds]
          ), 5000, "delete probe Broadcast rows");
        } catch {}
      }
      if (userId) {
        try { await timeout(db.query("delete from auth.users where id = $1::uuid", [userId]), 5000, "delete probe Auth identity"); } catch {}
      }
      await timeout(db.end(), 5000, "database connection cleanup");
    }
  }
}
main().catch(error => {
  console.error("PAIRWISE REALTIME REPLAY PROBE FAILED:", error?.stack || error?.message || error);
  process.exitCode = 1;
});
