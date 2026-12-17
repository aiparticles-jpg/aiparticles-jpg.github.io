import { createSupabaseContext } from "npm:@supabase/server";

const ALLOWED_ORIGIN = "https://aiparticles-jpg.github.io";
const AAD = new TextEncoder().encode("voicelink:push-permission:v1");

function jsonResponse(body: unknown, status = 200, origin = ALLOWED_ORIGIN) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Vary": "Origin"
    }
  });
}

function hexToBytes(hex: string): Uint8Array {
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error("invalid_key");
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function encryptPermission(payload: Record<string, unknown>, key: CryptoKey): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: AAD, tagLength: 128 },
    key,
    plaintext
  ));
  return "v1." + base64Url(iv) + "." + base64Url(encrypted);
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("Origin") ?? "";
  if (req.method === "OPTIONS") {
    if (origin && origin !== ALLOWED_ORIGIN) return new Response("forbidden", { status: 403 });
    return jsonResponse({ ok: true }, 200, origin || ALLOWED_ORIGIN);
  }
  if (origin && origin !== ALLOWED_ORIGIN) return jsonResponse({ ok: false, error: "origin_not_allowed" }, 403);
  if (req.method !== "POST") return jsonResponse({ ok: false, error: "method_not_allowed" }, 405);
  if (!req.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return jsonResponse({ ok: false, error: "expected_json" }, 400);
  }

  try {
    const { data: ctx, error: authError } = await createSupabaseContext(req, { auth: "user" });
    if (authError || !ctx?.userClaims?.id) {
      return jsonResponse({ ok: false, error: "invalid_access_token" }, authError?.status ?? 401);
    }
    if (ctx.jwtClaims?.is_anonymous !== true) {
      return jsonResponse({ ok: false, error: "anonymous_user_required" }, 403);
    }

    const body = await req.json();
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).length !== 1 ||
        typeof body.contact_surrogate !== "string" ||
        !/^[0-9a-f]{64}$/.test(body.contact_surrogate)) {
      return jsonResponse({ ok: false, error: "invalid_request" }, 400);
    }

    const admin = ctx.supabaseAdmin;
    const userId = String(ctx.userClaims.id).toLowerCase();

    const { data: keyHex, error: keyError } = await admin.rpc("get_push_permission_key_for_service_v1");
    if (keyError || typeof keyHex !== "string") {
      return jsonResponse({ ok: false, error: "permission_key_unavailable" }, 503);
    }

    const { data: materialRows, error: materialError } = await admin.rpc(
      "get_push_permission_pair_material_v1",
      { p_viewer_id: userId, p_contact_surrogate: body.contact_surrogate }
    );
    const material = Array.isArray(materialRows) ? materialRows[0] : materialRows;
    if (materialError || !material ||
        String(material.viewer_id).toLowerCase() !== userId ||
        typeof material.peer_id !== "string" ||
        typeof material.viewer_subscription_id !== "string" ||
        typeof material.peer_subscription_id !== "string" ||
        typeof material.sender_surrogate_for_peer !== "string") {
      return jsonResponse({ ok: false, error: "contact_or_device_not_ready" }, 403);
    }

    const key = await crypto.subtle.importKey(
      "raw",
      hexToBytes(keyHex),
      { name: "AES-GCM" },
      false,
      ["encrypt"]
    );

    const viewerToPeer = await encryptPermission({
      v: 1,
      purpose: "voicelink-push-permission",
      aud: "voicelink-render-push",
      allowed_sender_user_id: userId,
      recipient_subscription_id: material.peer_subscription_id,
      sender_surrogate_for_recipient: material.sender_surrogate_for_peer
    }, key);

    const peerToViewer = await encryptPermission({
      v: 1,
      purpose: "voicelink-push-permission",
      aud: "voicelink-render-push",
      allowed_sender_user_id: String(material.peer_id).toLowerCase(),
      recipient_subscription_id: material.viewer_subscription_id,
      sender_surrogate_for_recipient: body.contact_surrogate
    }, key);

    const { error: storeError } = await admin.rpc("store_pair_push_permissions_v1", {
      p_viewer_id: userId,
      p_contact_surrogate: body.contact_surrogate,
      p_viewer_to_peer: viewerToPeer,
      p_peer_to_viewer: peerToViewer
    });
    if (storeError) {
      return jsonResponse({ ok: false, error: "permission_store_failed" }, 503);
    }

    return jsonResponse({ ok: true, stored: true }, 200);
  } catch {
    return jsonResponse({ ok: false, error: "permission_issuance_failed" }, 500);
  }
});
