const express = require("express");
const crypto = require("crypto");
const { validatePushPermissionRequest } = require("./push-permission");
const { createOneSignalUserLookup } = require("./onesignal-user-lookup");
const { isActiveWebPushSubscription } = require("./onesignal-subscription");

const app = express();
const port = Number(process.env.PORT) || 3000;
const APP_ID = "6eba7e51-55f4-4230-b78b-70c6dd293054";
const ALLOWED_ORIGIN = "https://aiparticles-jpg.github.io";
const IDEMPOTENCY_TTL_MS = 120_000;
const RECIPIENT_MESSAGE_LIMIT = 5;
const RECIPIENT_OTHER_LIMIT = 2;
const idempotencyCache = new Map();
const rateCache = new Map();

const oneSignalUserLookup = createOneSignalUserLookup({
  minIntervalMs: 1100,
  maxRateLimitRetries: 2,
  onAttempt: details => {
    if (details.status === 429) {
      console.warn(JSON.stringify({
        event: "onesignal_user_lookup_rate_limited",
        status: details.status,
        attempt: details.attempt,
        retryAfterMs: details.retryAfterMs,
        elapsedMs: details.elapsedMs
      }));
    }
  }
});

app.disable("x-powered-by");

app.use(express.json({ limit: "16kb", strict: true }));

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin === ALLOWED_ORIGIN) {
    res.setHeader("Access-Control-Allow-Origin", ALLOWED_ORIGIN);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-VoiceLink-Diagnostic");
    res.setHeader("Access-Control-Expose-Headers", "X-VL-Request-Id, X-VL-Instance-Id, X-VL-Uptime-Ms, X-VL-Boot-Time");
  }
  if (req.method === "OPTIONS") return res.sendStatus(origin === ALLOWED_ORIGIN ? 204 : 403);
  next();
});

function cleanupCache(cache, now) {
  for (const [key, entry] of cache) {
    if ((entry.expiresAt ?? entry.resetAt ?? 0) <= now) cache.delete(key);
  }
}

function rateLimit(key, limit, windowMs, now) {
  let entry = rateCache.get(key);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + windowMs };
    rateCache.set(key, entry);
  }
  entry.count += 1;
  return entry.count <= limit;
}

function rateLimitSliding(key, limit, windowMs, now) {
  let entry = rateCache.get(key);
  if (!entry || !Array.isArray(entry.timestamps)) entry = { timestamps: [] };

  entry.timestamps = entry.timestamps.filter(timestamp => now - timestamp < windowMs);
  if (entry.timestamps.length >= limit) {
    entry.expiresAt = entry.timestamps[0] + windowMs;
    rateCache.set(key, entry);
    return false;
  }

  entry.timestamps.push(now);
  entry.expiresAt = entry.timestamps[0] + windowMs;
  rateCache.set(key, entry);
  return true;
}

function notificationText(event) {
  switch (event.event) {
    case "incoming_call": return "Входящий звонок в VoiceLink.";
    case "new_message": return "Новое сообщение в VoiceLink.";
    case "contact_request": return "Пользователь хочет добавить вас в контакты VoiceLink.";
    case "call_cancelled": return "Входящий вызов отменён.";
    case "call_ignored": return "Вызов отклонён.";
    case "call_ended": return "Звонок завершён.";
    case "call_answered": return "Собеседник ответил на ваш вызов в VoiceLink.";
    default: return "Новое событие VoiceLink.";
  }
}

async function submitOneSignal(event) {
  const apiKey = process.env.ONESIGNAL_REST_API_KEY;
  if (!apiKey) {
    const error = new Error("OneSignal is not configured");
    error.status = 503;
    error.category = "configuration";
    throw error;
  }

  const response = await fetch("https://api.onesignal.com/notifications", {
    method: "POST",
    headers: {
      "Authorization": "Key " + apiKey,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      app_id: APP_ID,
      target_channel: "push",
      include_subscription_ids: [event.recipient_subscription_id],
      headings: { en: "VoiceLink" },
      contents: { en: notificationText(event) },
      data: {
        event: event.event,
        sender_id: event.sender_surrogate || event.user_id,
        call_id: event.call_id,
        expires_at: event.expires_at,
        ...(event.event === "contact_request" ? { invitation_id: event.invitation_id } : {}),
        ...(event.sender_name ? { sender_name: event.sender_name } : {})
      }
    })
  });

  if (response.ok) return;
  const error = new Error("OneSignal request failed");
  error.status = response.status;
  error.category = response.status === 401 || response.status === 403
    ? "authorization"
    : response.status === 429
      ? "rate_limit"
      : response.status >= 500
        ? "provider_unavailable"
        : "provider_rejected";
  throw error;
}

async function submitWithRetry(event) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await submitOneSignal(event);
      return;
    } catch (error) {
      const retryable = error.status === 429 || error.status >= 500;
      if (!retryable || attempt === 2) throw error;
      await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
}

const BOOT_TIME = Date.now();
const INSTANCE_ID = crypto.randomUUID().slice(0, 12);

app.get("/__diag-plain", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.type("text").status(200).send("voicelink diagnostic plain ok");
});

app.get("/__diag-json", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.status(200).json({ ok: true, route: "__diag-json", serverTime: new Date().toISOString() });
});

// F7 diagnostic: same health response contract under an unrelated path name.
app.get("/__diag-status", (req, res) => {
  const started = Date.now();
  const requestId = String(req.query.vl_diag || req.get("X-VoiceLink-Diagnostic") || crypto.randomUUID()).slice(0, 80);
  res.set({
    "Cache-Control": "no-store",
    "X-VL-Request-Id": requestId,
    "X-VL-Instance-Id": INSTANCE_ID,
    "X-VL-Uptime-Ms": String(Math.round(process.uptime() * 1000)),
    "X-VL-Boot-Time": new Date(BOOT_TIME).toISOString()
  });
  console.log(JSON.stringify({ event: "diagnostic_status_request", requestId, instanceId: INSTANCE_ID, origin: req.get("Origin") || null, userAgent: req.get("User-Agent") || null, receivedAt: new Date().toISOString() }));
  res.on("finish", () => console.log(JSON.stringify({ event: "diagnostic_status_response", requestId, instanceId: INSTANCE_ID, status: res.statusCode, elapsedMs: Date.now() - started, completedAt: new Date().toISOString() })));
  res.status(200).json({ ok: true, service: "voicelink-backend", instanceId: INSTANCE_ID, bootTime: new Date(BOOT_TIME).toISOString(), serverTime: new Date().toISOString(), uptimeMs: Math.round(process.uptime() * 1000) });
});

// F5 diagnostic: same response contract as /health, served under a different path.
app.get("/__diag-health-alias", (req, res) => {
  const started = Date.now();
  const requestId = String(req.query.vl_diag || req.get("X-VoiceLink-Diagnostic") || crypto.randomUUID()).slice(0, 80);
  res.set({
    "Cache-Control": "no-store",
    "X-VL-Request-Id": requestId,
    "X-VL-Instance-Id": INSTANCE_ID,
    "X-VL-Uptime-Ms": String(Math.round(process.uptime() * 1000)),
    "X-VL-Boot-Time": new Date(BOOT_TIME).toISOString()
  });
  console.log(JSON.stringify({ event: "health_alias_request", requestId, instanceId: INSTANCE_ID, origin: req.get("Origin") || null, userAgent: req.get("User-Agent") || null, receivedAt: new Date().toISOString() }));
  res.on("finish", () => console.log(JSON.stringify({ event: "health_alias_response", requestId, instanceId: INSTANCE_ID, status: res.statusCode, elapsedMs: Date.now() - started, completedAt: new Date().toISOString() })));
  res.status(200).json({ ok: true, service: "voicelink-backend", instanceId: INSTANCE_ID, bootTime: new Date(BOOT_TIME).toISOString(), serverTime: new Date().toISOString(), uptimeMs: Math.round(process.uptime() * 1000) });
});

// F8 diagnostic-only health-name variants. The production /health handler below is untouched.
app.get(["/healthz", "/health-check", "/api/health"], (req, res) => {
  const started = Date.now();
  const requestId = String(req.query.vl_diag || req.get("X-VoiceLink-Diagnostic") || crypto.randomUUID()).slice(0, 80);
  res.set({
    "Cache-Control": "no-store",
    "X-VL-Request-Id": requestId,
    "X-VL-Instance-Id": INSTANCE_ID,
    "X-VL-Uptime-Ms": String(Math.round(process.uptime() * 1000)),
    "X-VL-Boot-Time": new Date(BOOT_TIME).toISOString()
  });
  console.log(JSON.stringify({ event: "health_variant_request", requestId, path: req.path, originalUrl: req.originalUrl, method: req.method, instanceId: INSTANCE_ID, userAgent: req.get("User-Agent") || null, receivedAt: new Date().toISOString() }));
  res.on("finish", () => console.log(JSON.stringify({ event: "health_variant_response", requestId, path: req.path, method: req.method, instanceId: INSTANCE_ID, status: res.statusCode, elapsedMs: Date.now() - started, completedAt: new Date().toISOString() })));
  res.status(200).json({ ok: true, service: "voicelink-backend", instanceId: INSTANCE_ID, bootTime: new Date(BOOT_TIME).toISOString(), serverTime: new Date().toISOString(), uptimeMs: Math.round(process.uptime() * 1000) });
});

app.get("/health", (req, res) => {
  const started = Date.now();
  const requestId = String(req.query.vl_diag || req.get("X-VoiceLink-Diagnostic") || crypto.randomUUID()).slice(0, 80);
  res.set({
    "Cache-Control": "no-store",
    "X-VL-Request-Id": requestId,
    "X-VL-Instance-Id": INSTANCE_ID,
    "X-VL-Uptime-Ms": String(Math.round(process.uptime() * 1000)),
    "X-VL-Boot-Time": new Date(BOOT_TIME).toISOString()
  });
  console.log(JSON.stringify({ event: "health_request", requestId, instanceId: INSTANCE_ID, origin: req.get("Origin") || null, userAgent: req.get("User-Agent") || null, uptimeMs: Math.round(process.uptime() * 1000), receivedAt: new Date().toISOString() }));
  res.on("finish", () => console.log(JSON.stringify({ event: "health_response", requestId, instanceId: INSTANCE_ID, status: res.statusCode, elapsedMs: Date.now() - started, completedAt: new Date().toISOString() })));
  res.status(200).json({ ok: true, service: "voicelink-backend", instanceId: INSTANCE_ID, bootTime: new Date(BOOT_TIME).toISOString(), serverTime: new Date().toISOString(), uptimeMs: Math.round(process.uptime() * 1000) });
});





function decodeCredential(token, keyHex) {
  if (typeof token !== "string" || token.length > 4096 ||
      typeof keyHex !== "string" || !/^[0-9a-f]{64}$/i.test(keyHex)) throw new Error("invalid_push_credential");
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") throw new Error("invalid_push_credential");
  const iv = Buffer.from(parts[1], "base64url");
  const encrypted = Buffer.from(parts[2], "base64url");
  if (iv.length !== 12 || encrypted.length < 17) throw new Error("invalid_push_credential");
  const decipher = crypto.createDecipheriv("aes-256-gcm", Buffer.from(keyHex, "hex"), iv);
  decipher.setAAD(Buffer.from("voicelink:owner-push-credential:v1", "utf8"));
  decipher.setAuthTag(encrypted.subarray(encrypted.length - 16));
  return JSON.parse(Buffer.concat([
    decipher.update(encrypted.subarray(0, encrypted.length - 16)),
    decipher.final()
  ]).toString("utf8"));
}

function sealToken(payload, keyHex, aadText) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", Buffer.from(keyHex, "hex"), iv);
  cipher.setAAD(Buffer.from(aadText, "utf8"));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final(), cipher.getAuthTag()]);
  return "v1." + iv.toString("base64url") + "." + encrypted.toString("base64url");
}

async function authenticatedSupabaseUser(req) {
  const authorization = req.get("Authorization") || "";
  const match = authorization.match(/^Bearer (.{20,})$/i);
  const supabaseUrl = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!match || !supabaseUrl || !anonKey) return null;
  let response;
  try {
    response = await fetch(supabaseUrl.replace(/\/$/, "") + "/auth/v1/user", {
      headers: { apikey: anonKey, Authorization: "Bearer " + match[1] }
    });
  } catch {
    return null;
  }
  if (!response.ok) return null;
  const user = await response.json().catch(() => null);
  if (!user || user.is_anonymous !== true || !/^[0-9a-f-]{36}$/i.test(user.id || "")) return null;
  return { user, accessToken: match[1] };
}

function validOwnerCredential(payload) {
  return !!payload && typeof payload === "object" && !Array.isArray(payload) &&
    Object.keys(payload).sort().join("|") === "aud|owner_user_id|purpose|subscription_id|v" &&
    payload.v === 1 && payload.purpose === "voicelink-owner-push-credential" &&
    payload.aud === "voicelink-render-push" &&
    /^[0-9a-f-]{36}$/i.test(payload.owner_user_id || "") &&
    /^[0-9a-f-]{36}$/i.test(payload.subscription_id || "");
}

async function issueDirectionalPermission({ credential, allowedSenderUserId, senderSurrogateForRecipient, keyHex }) {
  const owner = decodeCredential(credential, keyHex);
  if (!validOwnerCredential(owner) ||
      !/^[0-9a-f-]{36}$/i.test(allowedSenderUserId || "") ||
      !/^[0-9a-f]{16}$/.test(senderSurrogateForRecipient || "")) throw new Error("invalid_push_credential");
  return sealToken({
    v: 1, purpose: "voicelink-push-permission", aud: "voicelink-render-push",
    allowed_sender_user_id: allowedSenderUserId.toLowerCase(),
    recipient_subscription_id: owner.subscription_id,
    sender_surrogate_for_recipient: senderSurrogateForRecipient
  }, keyHex, "voicelink:push-permission:v1");
}

// Browser sends only its Supabase Auth token. Render looks up the OneSignal
// Subscription by the External ID that was linked after Auth became available.
app.post("/v2/register", async (req, res) => {
  try {
    const auth = await authenticatedSupabaseUser(req);
    if (!auth) return res.status(401).json({ ok: false, error: "anonymous_authentication_required" });
    const apiKey = process.env.ONESIGNAL_REST_API_KEY;
    const keyHex = process.env.PUSH_PERMISSION_AES256GCM_KEY;
    if (!apiKey || !keyHex) return res.status(503).json({ ok: false, error: "push_registration_not_configured" });
    const lookupStartedAt = Date.now();
    const lookup = await oneSignalUserLookup.lookup({ appId: APP_ID, externalId: auth.user.id, apiKey });
    if (!lookup.ok) {
      console.warn(JSON.stringify({
        event: "onesignal_user_lookup_rejected",
        status: lookup.status,
        appConfigured: Boolean(APP_ID),
        externalIdPresent: Boolean(auth.user.id),
        elapsedMs: Date.now() - lookupStartedAt
      }));
      return res.status(lookup.status === 404 ? 409 : 503).json({
        ok: false,
        error: lookup.status === 404 ? "onesignal_user_not_ready" : "onesignal_lookup_http_" + lookup.status
      });
    }
    const result = await lookup.json();
    const subscriptions = result.subscriptions || result.data?.subscriptions || result.user?.subscriptions || [];
    const subscription = subscriptions.find(item =>
      isActiveWebPushSubscription(item)
    );
    console.info(JSON.stringify({
      event: "onesignal_user_lookup_completed",
      status: lookup.status,
      elapsedMs: Date.now() - lookupStartedAt,
      webPushSubscriptionFound: Boolean(subscription),
      subscriptionCount: Array.isArray(subscriptions) ? subscriptions.length : 0,
      subscriptionSummary: Array.isArray(subscriptions) ? subscriptions.slice(0, 5).map(item => ({
        type: typeof item?.type === "string" ? item.type : null,
        enabled: typeof item?.enabled === "boolean" ? item.enabled : null,
        notificationTypes: item?.notification_types ?? null,
        invalidIdentifier: item?.invalid_identifier === true,
        hasId: typeof item?.id === "string" && /^[0-9a-f-]{36}$/i.test(item.id),
        hasToken: typeof item?.token === "string" && item.token.length > 0
      })) : []
    }));
    if (!subscription) return res.status(409).json({ ok: false, error: "web_push_subscription_not_ready" });
    const credential = sealToken({
      v: 1, purpose: "voicelink-owner-push-credential", aud: "voicelink-render-push",
      owner_user_id: auth.user.id.toLowerCase(), subscription_id: subscription.id.toLowerCase()
    }, keyHex, "voicelink:owner-push-credential:v1");
    return res.status(200).json({ ok: true, credential });
  } catch (error) {
    console.error(JSON.stringify({ event: "push_registration_failed", category: "internal" }));
    return res.status(503).json({ ok: false, error: "push_registration_unavailable" });
  }
});

// Verify that an opaque owner credential was issued for the authenticated caller.
app.post("/v2/validate-owner-credential", async (req, res) => {
  try {
    const auth = await authenticatedSupabaseUser(req);
    if (!auth) return res.status(401).json({ ok: false, error: "anonymous_authentication_required" });
    const keyHex = process.env.PUSH_PERMISSION_AES256GCM_KEY;
    if (!keyHex) return res.status(503).json({ ok: false, error: "push_permission_not_configured" });
    const owner = decodeCredential(req.body?.credential, keyHex);
    if (!validOwnerCredential(owner) || owner.owner_user_id.toLowerCase() !== auth.user.id.toLowerCase()) {
      return res.status(400).json({ ok: false, error: "invalid_push_credential" });
    }
    return res.status(200).json({ ok: true });
  } catch {
    return res.status(400).json({ ok: false, error: "invalid_push_credential" });
  }
});

// Validate an invitation credential against the actual invitation owner before
// the invitation is consumed. The redeemer is authenticated independently.
app.post("/v2/validate-invitation-credential", async (req, res) => {
  try {
    const auth = await authenticatedSupabaseUser(req);
    if (!auth) return res.status(401).json({ ok: false, error: "anonymous_authentication_required" });
    const keyHex = process.env.PUSH_PERMISSION_AES256GCM_KEY;
    if (!keyHex) return res.status(503).json({ ok: false, error: "push_permission_not_configured" });

    const expectedOwnerId = req.body?.expected_owner_user_id;
    if (!/^[0-9a-f-]{36}$/i.test(expectedOwnerId || "") ||
        expectedOwnerId.toLowerCase() === auth.user.id.toLowerCase()) {
      return res.status(400).json({ ok: false, error: "invalid_invitation_push_credential" });
    }

    const owner = decodeCredential(req.body?.credential, keyHex);
    if (!validOwnerCredential(owner) ||
        owner.owner_user_id.toLowerCase() !== expectedOwnerId.toLowerCase()) {
      return res.status(400).json({ ok: false, error: "invalid_invitation_push_credential" });
    }

    return res.status(200).json({ ok: true });
  } catch {
    return res.status(400).json({ ok: false, error: "invalid_invitation_push_credential" });
  }
});

// Convert an inviter's opaque owner credential into a permission for the
// authenticated redeemer. No Subscription ID leaves Render.
app.post("/v2/permission", async (req, res) => {
  try {
    const auth = await authenticatedSupabaseUser(req);
    if (!auth) return res.status(401).json({ ok: false, error: "anonymous_authentication_required" });
    const keyHex = process.env.PUSH_PERMISSION_AES256GCM_KEY;
    if (!keyHex) return res.status(503).json({ ok: false, error: "push_permission_not_configured" });
    const owner = decodeCredential(req.body?.owner_credential, keyHex);
    if (!validOwnerCredential(owner) || owner.owner_user_id.toLowerCase() === auth.user.id.toLowerCase()) {
      return res.status(400).json({ ok: false, error: "invalid_push_credential" });
    }
    const permission = await issueDirectionalPermission({
      credential: req.body.owner_credential,
      allowedSenderUserId: auth.user.id,
      senderSurrogateForRecipient: req.body.sender_surrogate_for_recipient,
      keyHex
    });
    return res.status(200).json({ ok: true, permission });
  } catch {
    return res.status(400).json({ ok: false, error: "invalid_push_credential" });
  }
});

// The sender shares their opaque owner credential through an E2EE pairwise
// message. Supabase resolves the existing pair and asks Render to delegate it
// to that pair's other Auth identity.
app.post("/v2/delegate-permission", async (req, res) => {
  try {
    const auth = await authenticatedSupabaseUser(req);
    if (!auth) return res.status(401).json({ ok: false, error: "anonymous_authentication_required" });
    const keyHex = process.env.PUSH_PERMISSION_AES256GCM_KEY;
    if (!keyHex) return res.status(503).json({ ok: false, error: "push_permission_not_configured" });
    const owner = decodeCredential(req.body?.owner_credential, keyHex);
    if (!validOwnerCredential(owner) || owner.owner_user_id.toLowerCase() !== auth.user.id.toLowerCase()) {
      return res.status(400).json({ ok: false, error: "invalid_push_credential" });
    }
    const permission = await issueDirectionalPermission({
      credential: req.body.owner_credential,
      allowedSenderUserId: req.body.allowed_sender_user_id,
      senderSurrogateForRecipient: req.body.sender_surrogate_for_recipient,
      keyHex
    });
    return res.status(200).json({ ok: true, permission });
  } catch {
    return res.status(400).json({ ok: false, error: "invalid_push_credential" });
  }
});

// Pairwise push endpoint. The recipient is resolved only from the encrypted directional permission.
app.post("/v2/push", async (req, res) => {
  const auth = await authenticatedSupabaseUser(req);
  if (!auth || auth.user.id.toLowerCase() !== String(req.body?.user_id || "").toLowerCase()) {
    return res.status(401).json({ ok: false, error: "anonymous_authentication_required" });
  }
  const now = Date.now();
  cleanupCache(idempotencyCache, now);
  cleanupCache(rateCache, now);

  const permissionKey = process.env.PUSH_PERMISSION_AES256GCM_KEY;
  if (!permissionKey) {
    return res.status(503).json({ ok: false, error: "push_permission_not_configured" });
  }

  const event = validatePushPermissionRequest(req.body, now, permissionKey);
  if (!event) return res.status(400).json({ ok: false, error: "invalid_request_or_permission" });

  const ip = req.ip || req.socket.remoteAddress || "unknown";
  const isMessage = event.event === "new_message";
  const ipLimit = isMessage ? 60 : 10;
  const userLimit = isMessage ? 30 : 5;
  const recipientLimit = isMessage ? RECIPIENT_MESSAGE_LIMIT : RECIPIENT_OTHER_LIMIT;
  const recipientCategory = isMessage ? "messages" : "other";

  const ipAllowed = rateLimit("ip:" + ip, ipLimit, 60_000, now);
  const userAllowed = rateLimit("user:" + event.user_id, userLimit, 60_000, now);
  const recipientAllowed = rateLimitSliding(
    "recipient:" + event.recipient_subscription_id + ":" + recipientCategory,
    recipientLimit,
    60_000,
    now
  );

  if (!ipAllowed || !userAllowed || !recipientAllowed) {
    return res.status(429).json({ ok: false, error: "rate_limited" });
  }

  const idempotencyKey = event.call_id + ":" + event.event;
  if (idempotencyCache.has(idempotencyKey)) {
    return res.status(200).json({ ok: true, duplicate: true });
  }

  try {
    await submitWithRetry(event);
    idempotencyCache.set(idempotencyKey, { expiresAt: now + IDEMPOTENCY_TTL_MS });
    return res.status(200).json({ ok: true, accepted: true });
  } catch (error) {
    const status = error.status === 400 ? 400 :
      error.status === 401 || error.status === 403 ? 502 :
      error.status === 429 ? 503 :
      error.status >= 500 ? 503 : 502;
    console.error(JSON.stringify({
      timestamp: new Date().toISOString(),
      status: error.status || null,
      event_type: event.event,
      category: error.category || "internal",
      route: "v2"
    }));
    return res.status(status).json({
      ok: false,
      error: status === 400 ? "invalid_push_target" :
        error.category === "authorization" ? "push_configuration_error" :
        "push_unavailable"
    });
  }
});

app.listen(port, "0.0.0.0", () => {
  console.log(`VoiceLink backend listening on port ${port}`);
});
