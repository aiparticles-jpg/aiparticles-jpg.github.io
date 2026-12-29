#!/usr/bin/env node
import crypto from "node:crypto";
import pg from "pg";
import { createClient } from "@supabase/supabase-js";

const { Client } = pg;

const PROJECT_REF = "lcmccpecmtnqknthtijl";
const EVENT = "PAIRWISE_PRIVATE_BROADCAST_PROBE";

function fail(message) {
  throw new Error(message);
}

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

  let api;
  let db;
  try {
    api = new URL(apiUrl);
    db = new URL(dbUrl);
  } catch {
    fail("A Supabase connection URL is invalid.");
  }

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

async function waitForChannel(channel, expectedStatuses, timeoutMs, label) {
  return timeout(new Promise(resolve => {
    let finished = false;
    channel.subscribe((status, error) => {
      if (finished) return;
      if (expectedStatuses.includes(status) || status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        finished = true;
        resolve({ status, error });
      }
    });
  }), timeoutMs, label);
}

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
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false
      }
    }
  );

  const probeId = crypto.randomUUID();
  let userId = null;
  let ownTopic = null;
  let ownChannel = null;
  let deniedChannel = null;
  let dbConnected = false;

  try {
    await db.connect();
    dbConnected = true;

    const identity = await db.query(
      "select current_user as database_role, to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null as send_exists"
    );
    if (identity.rows[0].database_role !== "postgres" || !identity.rows[0].send_exists) {
      fail("Database connection is not authorized to call the expected Realtime send function.");
    }

    const authResult = await supabase.auth.signInAnonymously();
    if (authResult.error) fail("Anonymous Auth setup failed: " + authResult.error.message);
    userId = authResult.data.user?.id;
    const accessToken = authResult.data.session?.access_token;
    if (!userId || !accessToken) fail("Anonymous Auth did not return a user and access token.");

    await supabase.realtime.setAuth(accessToken);

    ownTopic = "inbox:" + userId;
    let resolveReceived;
    const received = new Promise(resolve => { resolveReceived = resolve; });

    ownChannel = supabase.channel(ownTopic, { config: { private: true } });
    ownChannel.on("broadcast", { event: EVENT }, message => {
      const body = message?.payload ?? message;
      if (body?.probe_id === probeId) resolveReceived(body);
    });

    const ownStatus = await waitForChannel(ownChannel, ["SUBSCRIBED"], 15000, "own private inbox subscription");
    if (ownStatus.status !== "SUBSCRIBED") {
      fail("Could not subscribe to own private inbox topic: " + ownStatus.status);
    }

    const broadcastPayload = {
      probe_id: probeId,
      record: {
        sender_surrogate: "a".repeat(64),
        conversation_context: "b".repeat(64),
        inbox_seq: 1,
        sender_seq: 16777215,
        payload: { version: 2, ciphertext: "probe" }
      }
    };

    await db.query(
      "select realtime.send($1::jsonb, $2::text, $3::text, true)",
      [JSON.stringify(broadcastPayload), EVENT, ownTopic]
    );

    const receivedPayload = await timeout(received, 12000, "private Realtime Broadcast delivery");
    if (receivedPayload?.probe_id !== probeId) {
      fail("The own-topic Broadcast did not return the matching probe id.");
    }
    const serialized = JSON.stringify(receivedPayload);
    if (serialized.includes(userId)) {
      fail("The Broadcast payload unexpectedly contains the recipient Auth UUID.");
    }

    const otherTopic = "inbox:" + crypto.randomUUID();
    deniedChannel = supabase.channel(otherTopic, { config: { private: true } });
    const deniedStatus = await waitForChannel(
      deniedChannel,
      ["CHANNEL_ERROR"],
      10000,
      "cross-user private inbox authorization"
    );
    if (deniedStatus.status !== "CHANNEL_ERROR") {
      fail("Cross-user inbox subscription was not rejected; status=" + deniedStatus.status);
    }

    console.log("PASS: realtime.send delivered a private Broadcast to the authenticated user's own inbox topic.");
    console.log("PASS: the Broadcast payload contained no Auth UUID.");
    console.log("PASS: the same user was denied access to a different inbox topic.");
  } finally {
    if (ownChannel) {
      try { await supabase.removeChannel(ownChannel); } catch {}
    }
    if (deniedChannel) {
      try { await supabase.removeChannel(deniedChannel); } catch {}
    }
    try { await supabase.auth.signOut(); } catch {}

    if (dbConnected) {
      if (ownTopic) {
        try {
          await db.query(
            "delete from realtime.messages where topic = $1 and event = $2 and payload->>'probe_id' = $3",
            [ownTopic, EVENT, probeId]
          );
        } catch {}
      }
      if (userId) {
        try { await db.query("delete from auth.users where id = $1::uuid", [userId]); } catch {}
      }
      await db.end();
    }
  }
}

main().catch(error => {
  console.error("PAIRWISE PRIVATE BROADCAST PROBE FAILED:", error?.message || error);
  process.exitCode = 1;
});
