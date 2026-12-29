import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin"
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...corsHeaders, "Content-Type": "application/json" }
});
const surrogate = /^[0-9a-f]{16}$/;
const validPayload = (payload: any): boolean => {
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      payload.v !== 3 || Object.keys(payload).sort().join(",") !== "items,v" ||
      !Array.isArray(payload.items) || payload.items.length < 1 || payload.items.length > 3) return false;
  const types = payload.items.map((item: any) => item?.type);
  const ordered =
    (types.length === 1 && !["rotation", "permissions"].includes(types[0])) ||
    (types.length === 2 && (
      (types[0] === "rotation" && !["rotation", "permissions"].includes(types[1])) ||
      (types[0] === "permissions" && !["rotation", "permissions"].includes(types[1]))
    )) ||
    (types.length === 3 && types[0] === "rotation" && types[1] === "permissions" &&
      !["rotation", "permissions"].includes(types[2]));
  return ordered && payload.items.every((item: any) =>
    item && typeof item === "object" && !Array.isArray(item) &&
    Object.keys(item).sort().join(",") === "data,type,v" &&
    typeof item.type === "string" && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(item.type) &&
    item.v === 1 && typeof item.data === "string" &&
    /^[A-Za-z0-9_-]{40,60000}$/.test(item.data)
  );
};

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
  const url = Deno.env.get("SUPABASE_URL")!;
  const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
  const auth = req.headers.get("Authorization") || "";
  const userClient = createClient(url, anon, {
    global: { headers: { Authorization: auth } },
    auth: { persistSession: false }
  });
  const { data: { user }, error: userError } = await userClient.auth.getUser();
  if (userError || !user || user.is_anonymous !== true) {
    return json({ ok: false, error: "anonymous_authentication_required" }, 401);
  }
  let body: any;
  try { body = await req.json(); } catch { return json({ ok: false, error: "invalid_json" }, 400); }
  if (!surrogate.test(body?.contact_surrogate) ||
      typeof body?.sender_seq !== "string" ||
      !/^(0|[1-9][0-9]{0,18})$/.test(body.sender_seq) ||
      BigInt(body.sender_seq) > 9223372036854775807n ||
      !validPayload(body.payload)) {
    return json({ ok: false, error: "invalid_pairwise_message" }, 400);
  }
  const { data: rows, error } = await userClient.rpc("submit_pairwise_message_v1", {
    p_contact_surrogate: body.contact_surrogate,
    p_sender_seq: body.sender_seq,
    p_payload: body.payload
  });
  const row = Array.isArray(rows) ? rows[0] : rows;
  if (error || !row) return json({ ok: false, error: "pairwise_message_submit_failed" }, 409);
  return json({
    ok: true, message_id: String(row.message_id),
    inbox_seq: String(row.inbox_seq), created_at: row.created_at
  });
});
