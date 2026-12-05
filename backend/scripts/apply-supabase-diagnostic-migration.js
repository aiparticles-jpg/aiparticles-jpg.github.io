#!/usr/bin/env node
"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { Client } = require("pg");
const PROJECT_REF = "lcmccpecmtnqknthtijl";
function validateConfiguration() {
  const dbUrl = process.env.SUPABASE_DB_URL;
  const apiUrl = process.env.SUPABASE_URL;
  if (!dbUrl || !apiUrl) throw new Error("SUPABASE_DB_URL or SUPABASE_URL is missing.");
  const db = new URL(dbUrl), api = new URL(apiUrl);
  if (api.protocol !== "https:" || api.hostname !== PROJECT_REF + ".supabase.co") throw new Error("SUPABASE_URL does not point to the expected VoiceLink project.");
  if (!["postgres:", "postgresql:"].includes(db.protocol) || !db.hostname.endsWith(".pooler.supabase.com") ||
      decodeURIComponent(db.username) !== "postgres." + PROJECT_REF || db.port !== "5432") throw new Error("SUPABASE_DB_URL must be this project's Session pooler URI on port 5432.");
}
async function main() {
  validateConfiguration();
  const sql = await fs.readFile(path.join(__dirname, "../../supabase/migrations/20261204010000_diagnostic_sessions.sql"), "utf8");
  const db = new Client({ connectionString: process.env.SUPABASE_DB_URL, ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 15000 });
  try {
    await db.connect();
    const identity = await db.query("select current_user as database_role, to_regclass('auth.users') is not null as has_auth_users");
    if (identity.rows[0].database_role !== "postgres" || !identity.rows[0].has_auth_users) throw new Error("Connected database is not the expected VoiceLink Supabase project / postgres role.");
    await db.query("begin");
    try {
      await db.query("select pg_advisory_xact_lock(hashtext($1))", ["voicelink:20261204:diagnostic-sessions"]);
      await db.query(sql);
      const check = await db.query(`select to_regclass('public.diagnostic_sessions') is not null as has_table,
        exists(select 1 from pg_class where oid='public.diagnostic_sessions'::regclass and relrowsecurity) as rls_enabled,
        exists(select 1 from pg_policies where schemaname='public' and tablename='diagnostic_sessions' and policyname='diagnostic_sessions_insert_own' and cmd='INSERT') as has_insert_policy,
        exists(select 1 from pg_policies where schemaname='public' and tablename='diagnostic_sessions' and policyname='diagnostic_sessions_select_own' and cmd='SELECT') as has_select_policy`);
      const state = check.rows[0];
      if (!state.has_table || !state.rls_enabled || !state.has_insert_policy || !state.has_select_policy) throw new Error("Diagnostic sessions migration verification failed: " + JSON.stringify(state));
      await db.query("commit");
      console.log("Verified diagnostic_sessions with RLS and per-user INSERT/SELECT policies.");
    } catch (error) { await db.query("rollback"); throw error; }
  } finally { await db.end(); }
}
main().catch(error => { console.error("Supabase diagnostic sessions migration failed:", error.message); process.exitCode = 1; });
