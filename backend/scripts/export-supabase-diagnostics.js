#!/usr/bin/env node
"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { Client } = require("pg");
const PROJECT_REF = "lcmccpecmtnqknthtijl";
async function main() {
  const value = process.env.SUPABASE_DB_URL;
  if (!value) throw new Error("SUPABASE_DB_URL is missing.");
  const url = new URL(value);
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname.endsWith(".pooler.supabase.com") ||
      decodeURIComponent(url.username) !== "postgres." + PROJECT_REF || url.port !== "5432") throw new Error("Database URL is not the expected VoiceLink Session pooler.");
  const db = new Client({ connectionString: value, ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 15000 });
  try {
    await db.connect();
    const result = await db.query(`select id, user_id, created_at, captured_at, app_version, metadata, app_log, service_worker_log
      from public.diagnostic_sessions order by created_at desc, id desc limit 20`);
    const output = { exported_at: new Date().toISOString(), count: result.rowCount, sessions: result.rows };
    const target = path.resolve(process.env.DIAGNOSTIC_EXPORT_PATH || "diagnostic-sessions.json");
    await fs.writeFile(target, JSON.stringify(output, null, 2) + "\n", { mode: 0o600 });
    console.log("Exported " + result.rowCount + " diagnostic sessions to " + target);
  } finally { await db.end(); }
}
main().catch(error => { console.error("Diagnostic export failed:", error.message); process.exitCode = 1; });
