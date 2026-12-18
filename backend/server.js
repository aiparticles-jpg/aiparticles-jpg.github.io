const express = require("express");
const { issueDeviceAttestation } = require("./device-registration");
const { validatePushPermissionRequest } = require("./push-permission");

const app = express();
const port = Number(process.env.PORT) || 3000;
const APP_ID = "6eba7e51-55f4-4230-b78b-70c6dd293054";
const ALLOWED_ORIGIN = "https://aiparticles-jpg.github.io";
const ALLOWED_EVENTS = new Set([
  "incoming_call",
  "new_message",
  "contact_request",
  "call_cancelled",
  "call_ignored",
  "call_ended"
]);
const WINDOW_MS = 60_000;
const IDEMPOTENCY_TTL_MS = 120_000;
const RECIPIENT_MESSAGE_LIMIT = 5;
const RECIPIENT_OTHER_LIMIT = 2;
const idempotencyCache = new Map();
const rateCache = new Map();

app.disable("x-powered-by");

// Temporary ingress-to-Express trace for diagnostic routes only.
app.use((req, res, next) => {
  const path = req.path;
  const isDiagnostic = path.startsWith("/__diag-") ||
    /^\/(?:api\/)?health(?:\/|$|-|z)/i.test(path) ||
    path === "/status" ||
    Boolean(req.query.vl_diag);
  if (!isDiagnostic) return next();

  const started = Date.now();
  const diagnosticId = String(req.query.vl_diag || req.get("X-VoiceLink-Diagnostic") || "").slice(0, 80);
  const traceId = crypto.randomUUID();
  console.log(JSON.stringify({
    event: "diagnostic_ingress",
    traceId,
    diagnosticId: diagnosticId || null,
    method: req.method,
    path,
    originalUrl: req.originalUrl,
    origin: req.get("Origin") || null,
    userAgent: req.get("User-Agent") || null,
    receivedAt: new Date().toISOString()
  }));
  res.on("finish", () => console.log(JSON.stringify({
    event: "diagnostic_ingress_response",
    traceId,
    diagnosticId: diagnosticId || null,
    method: req.method,
    path,
    status: res.statusCode,
    elapsedMs: Date.now() - started,
    completedAt: new Date().toISOString()
  })));
  next();
});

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

function isUuid(value) {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function validateRequest(body, now) {
  if (!body || typeof body !== "object" || Array.isArray(body) || body.v !== 1) return null;
  const { user_id, timestamp, event, call_id, recipient_subscription_id, expires_at, sender_name, invitation_id } = body;
  if (!isUuid(user_id)) return null;
  if (!Number.isSafeInteger(timestamp) || Math.abs(now - timestamp) > WINDOW_MS) return null;
  if (!ALLOWED_EVENTS.has(event)) return null;
  if (!isUuid(call_id)) return null;
  if (event === "contact_request" && (typeof invitation_id !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(invitation_id))) return null;
  if (typeof recipient_subscription_id !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(recipient_subscription_id)) return null;
  if (!Number.isSafeInteger(expires_at)) return null;
  if (sender_name !== undefined && (typeof sender_name !== "string" || sender_name.length > 40 || sender_name.trim() !== sender_name || /[\u0000-\u001f\u007f]/.test(sender_name))) return null;

  return {
    user_id,
    event,
    call_id,
    recipient_subscription_id,
    expires_at,
    ...(event === "contact_request" ? { invitation_id, ...(typeof sender_name === "string" && sender_name ? { sender_name } : {}) } : {})
  };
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

const crypto = require("crypto");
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


// Temporary Firefox Fetch diagnostic endpoints. Existing /health is unchanged.
function sendHealthProbe(req, res, includeDiagnosticHeaders) {
  const started = Date.now();
  const requestId = String(req.query.vl_diag || crypto.randomUUID()).slice(0, 80);
  res.set("Cache-Control", "no-store");
  if (includeDiagnosticHeaders) {
    res.set({
      "X-VL-Request-Id": requestId,
      "X-VL-Instance-Id": INSTANCE_ID,
      "X-VL-Uptime-Ms": String(Math.round(process.uptime() * 1000)),
      "X-VL-Boot-Time": new Date(BOOT_TIME).toISOString()
    });
  }
  console.log(JSON.stringify({
    event: "health_probe_request",
    probe: includeDiagnosticHeaders ? "with_headers" : "minimal",
    requestId,
    instanceId: INSTANCE_ID,
    origin: req.get("Origin") || null,
    userAgent: req.get("User-Agent") || null,
    receivedAt: new Date().toISOString()
  }));
  res.on("finish", () => console.log(JSON.stringify({
    event: "health_probe_response",
    probe: includeDiagnosticHeaders ? "with_headers" : "minimal",
    requestId,
    status: res.statusCode,
    elapsedMs: Date.now() - started
  })));
  res.status(200).json({
    ok: true,
    service: "voicelink-backend",
    probe: includeDiagnosticHeaders ? "with_headers" : "minimal",
    instanceId: INSTANCE_ID,
    bootTime: new Date(BOOT_TIME).toISOString(),
    serverTime: new Date().toISOString(),
    uptimeMs: Math.round(process.uptime() * 1000)
  });
}

app.get("/health-probe", (req, res) => sendHealthProbe(req, res, false));
app.get("/health-probe-headers", (req, res) => sendHealthProbe(req, res, true));



// Additive device-ownership proof endpoint. The authenticated Supabase JWT,
// not a caller-supplied user_id, determines the owner of the subscription.
app.post("/v1/register-device", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const now = Date.now();
  cleanupCache(rateCache, now);
  const ip = req.ip || req.socket.remoteAddress || "unknown";
  if (!rateLimitSliding("device-registration:" + ip, 12, 60_000, now)) {
    return res.status(429).json({ ok: false, error: "rate_limited" });
  }

  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).length !== 1 || typeof body.subscription_id !== "string") {
    return res.status(400).json({ ok: false, error: "invalid_request" });
  }
  const authorization = req.get("Authorization") || "";
  const match = authorization.match(/^Bearer\s+([^\s]+)$/i);
  if (!match) return res.status(401).json({ ok: false, error: "invalid_access_token" });

  try {
    const result = await issueDeviceAttestation({
      accessToken: match[1],
      subscriptionId: body.subscription_id,
      config: {
        supabaseUrl: process.env.SUPABASE_URL,
        supabasePublishableKey: process.env.SUPABASE_PUBLISHABLE_KEY,
        oneSignalRestApiKey: process.env.ONESIGNAL_REST_API_KEY,
        oneSignalAppId: APP_ID,
        attestationSecret: process.env.DEVICE_ATTESTATION_SECRET
      },
      now
    });
    return res.status(200).json({
      ok: true,
      attestation: result.attestation,
      issued_at: result.issued_at,
      expires_at: result.expires_at
    });
  } catch (error) {
    const status = [400, 401, 403, 503].includes(error.status) ? error.status : 503;
    console.warn(JSON.stringify({
      event: "device_registration_rejected",
      code: error.code || "internal",
      status,
      at: new Date().toISOString()
    }));
    return res.status(status).json({
      ok: false,
      error: error.code || "registration_unavailable"
    });
  }
});

app.post("/v1/push", async (req, res) => {
  const now = Date.now();
  cleanupCache(idempotencyCache, now);
  cleanupCache(rateCache, now);

  const event = validateRequest(req.body, now);
  if (!event) return res.status(400).json({ ok: false, error: "invalid_request" });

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
      category: error.category || "internal"
    }));
    return res.status(status).json({
      ok: false,
      error: status === 400 ? "invalid_push_target" :
        error.category === "authorization" ? "push_configuration_error" :
        "push_unavailable"
    });
  }
});


// Pairwise push endpoint. Unlike /v1/push, this route never accepts a recipient Subscription ID.
app.post("/v2/push", async (req, res) => {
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

// Isolated Supabase Realtime private-channel test. Not used by VoiceLink calls.
const SUPABASE_TEST_TOPIC = "voicelink-realtime-test-9224dd59711e2e0aab5aed1572e4d6c0";
const SUPABASE_TEST_EVENT = "vl-test-message";

app.post("/v1/test/realtime", async (req, res) => {
  const now = Date.now();
  cleanupCache(rateCache, now);

  const ip = req.ip || req.socket.remoteAddress || "unknown";
  if (!rateLimitSliding("supabase-test:" + ip, 10, 60_000, now)) {
    return res.status(429).json({ ok: false, error: "rate_limited" });
  }

  const message = req.body && typeof req.body.message === "string"
    ? req.body.message.trim()
    : "";
  if (!message || message.length > 160 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(message)) {
    return res.status(400).json({ ok: false, error: "invalid_message" });
  }

  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseSecretKey = process.env.SUPABASE_SECRET_KEY;
  if (!supabaseUrl || !supabaseSecretKey) {
    return res.status(503).json({ ok: false, error: "supabase_test_not_configured" });
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(supabaseUrl);
  } catch {
    return res.status(503).json({ ok: false, error: "supabase_test_configuration_error" });
  }
  if (parsedUrl.protocol !== "https:" || !parsedUrl.hostname.endsWith(".supabase.co")) {
    return res.status(503).json({ ok: false, error: "supabase_test_configuration_error" });
  }

  try {
    // Supabase documents this endpoint form for a single private Broadcast.
    const endpoint = parsedUrl.origin +
      "/realtime/v1/api/broadcast/" + encodeURIComponent(SUPABASE_TEST_TOPIC) +
      "/events/" + encodeURIComponent(SUPABASE_TEST_EVENT) + "?private=true";
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "apikey": supabaseSecretKey,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        message,
        sent_at: new Date().toISOString(),
        test_id: crypto.randomUUID()
      })
    });

    if (!response.ok) {
      console.error(JSON.stringify({
        event: "supabase_test_publish_failed",
        status: response.status,
        at: new Date().toISOString()
      }));
      return res.status(502).json({ ok: false, error: "supabase_publish_failed", provider_status: response.status });
    }

    return res.status(200).json({ ok: true, accepted: true });
  } catch (error) {
    console.error(JSON.stringify({
      event: "supabase_test_publish_error",
      error: String(error && error.message || error).slice(0, 200),
      at: new Date().toISOString()
    }));
    return res.status(502).json({ ok: false, error: "supabase_unavailable" });
  }
});


app.get("/__diag-fetch", (req, res) => {
  const started = Date.now();
  const diagnosticId = String(req.query.vl_diag || crypto.randomUUID()).slice(0, 80);
  console.log(JSON.stringify({
    event: "fetch_diagnostic_page_request",
    diagnosticId,
    userAgent: req.get("User-Agent") || null,
    receivedAt: new Date().toISOString()
  }));
  res.set({
    "Cache-Control": "no-store",
    "Content-Type": "text/html; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "X-VL-Diagnostic-Page-Id": diagnosticId
  });
  res.status(200).send(`<!doctype html>
<html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>VoiceLink — fetch / XHR diagnostic</title>
<style>
body{font:16px system-ui,sans-serif;max-width:760px;margin:24px auto;padding:0 16px;background:#111;color:#eee}
.test-banner{display:block;padding:14px 16px;margin:0 0 18px;border-radius:10px;background:#65f0ff;color:#00242a;font-weight:900;letter-spacing:.04em}
button{font:inherit;padding:12px 18px;margin:12px 8px 12px 0;border:0;border-radius:8px;font-weight:700}
#run{background:#ff4fd8;color:#190018}
#copy{background:#7cf0c8;color:#06251b}
#copy:disabled{opacity:.45}
#copyStatus{display:inline-block;font-size:14px;color:#b8f7d9}
pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#222;padding:12px;border-radius:8px}
</style>
<div class="test-banner" style="background:#ff5b36;color:#240900">F8 · BATCH URL / METHOD / API MATRIX · BUILD 2026-12-05</div>
<h2>Firefox: расширенная матрица URL, методов и способов запроса</h2>
<p>Один запуск проверяет варианты пути и кодирования, GET/HEAD, fetch/XHR и навигацию iframe. Нейтральный маршрут /__diag-status служит контролем.</p>
<button id="run">Запустить полную матрицу F8</button><button id="copy" disabled>Скопировать результат</button><span id="copyStatus" role="status">Сначала запусти тест.</span><pre id="out">Ожидание запуска…</pre>
<script>
const out=document.querySelector("#out"),btn=document.querySelector("#run"),copyBtn=document.querySelector("#copy"),copyStatus=document.querySelector("#copyStatus");
const stamp=()=>new Date().toISOString();
let resultText="";
async function copyResult(){
 if(!resultText)return false;
 try{
  if(navigator.clipboard&&navigator.clipboard.writeText){await navigator.clipboard.writeText(resultText);return true;}
 }catch(e){}
 try{
  const area=document.createElement("textarea");area.value=resultText;area.setAttribute("readonly","");area.style.position="fixed";area.style.opacity="0";document.body.appendChild(area);area.select();
  const ok=document.execCommand("copy");area.remove();return ok;
 }catch(e){return false;}
}
function fetchTest(path,label,method="GET"){
 const id="diag_fetch_"+Date.now()+"_"+Math.random().toString(16).slice(2);
 const url=path+(path.includes("?")?"&":"?")+"vl_diag="+encodeURIComponent(id);
 const started=performance.now();
 return fetch(url,{method,cache:"no-store",credentials:"same-origin"}).then(async r=>{
  const body=await r.text();
  return {label,path,method,status:r.status,ok:r.ok,type:r.type,redirected:r.redirected,url:r.url,elapsedMs:Math.round(performance.now()-started),diagnosticHeader:r.headers.get("x-vl-diagnostic-page-id"),requestId:r.headers.get("x-vl-request-id"),bodyPreview:body.slice(0,240)};
 }).catch(e=>({label,path,error:{name:e.name,message:e.message},elapsedMs:Math.round(performance.now()-started),online:navigator.onLine}));
}
function xhrTest(path,label,method="GET"){
 const id="diag_xhr_"+Date.now()+"_"+Math.random().toString(16).slice(2);
 const url=path+(path.includes("?")?"&":"?")+"vl_diag="+encodeURIComponent(id);
 const started=performance.now();
 return new Promise(resolve=>{
  const x=new XMLHttpRequest();
  x.open(method,url,true);x.timeout=10000;
  x.onload=()=>resolve({label,path,method,status:x.status,readyState:x.readyState,responseType:x.responseType,contentType:x.getResponseHeader("content-type"),requestId:x.getResponseHeader("x-vl-request-id"),elapsedMs:Math.round(performance.now()-started),bodyPreview:String(x.responseText||"").slice(0,240)});
  x.onerror=()=>resolve({label,path,method,event:"error",status:x.status,readyState:x.readyState,elapsedMs:Math.round(performance.now()-started)});
  x.ontimeout=()=>resolve({label,path,method,event:"timeout",status:x.status,readyState:x.readyState,elapsedMs:Math.round(performance.now()-started)});
  x.onabort=()=>resolve({label,path,method,event:"abort",status:x.status,readyState:x.readyState,elapsedMs:Math.round(performance.now()-started)});
  try{x.send();}catch(e){resolve({label,path,error:{name:e.name,message:e.message},elapsedMs:Math.round(performance.now()-started)});}
 });
}
function iframeTest(path,label){
 const id="diag_iframe_"+Date.now()+"_"+Math.random().toString(16).slice(2);
 const url=path+(path.includes("?")?"&":"?")+"vl_diag="+encodeURIComponent(id);
 const started=performance.now();
 return new Promise(resolve=>{
  const frame=document.createElement("iframe");
  frame.style.cssText="position:fixed;width:1px;height:1px;left:-10px;top:-10px;opacity:0";
  let settled=false;
  const finish=(event)=>{if(settled)return;settled=true;let preview=null;try{preview=String(frame.contentDocument?.body?.innerText||"").slice(0,160)}catch(e){};frame.remove();resolve({label,path,event,elapsedMs:Math.round(performance.now()-started),bodyPreview:preview});};
  frame.onload=()=>finish("load");
  frame.onerror=()=>finish("error");
  document.body.appendChild(frame);
  frame.src=url;
  setTimeout(()=>finish("timeout"),10000);
 });
}
copyBtn.addEventListener("click",async()=>{
 copyStatus.textContent="Копирую…";
 const ok=await copyResult();
 copyStatus.textContent=ok?"Результат скопирован.":"Не удалось скопировать автоматически. Выдели текст результата вручную.";
});
btn.addEventListener("click",async()=>{
 btn.disabled=true;copyBtn.disabled=true;copyStatus.textContent="Тест выполняется…";out.textContent="Выполняется…";
 const env={href:location.href,origin:location.origin,userAgent:navigator.userAgent,online:navigator.onLine,secureContext:isSecureContext,startedAt:stamp()};
 const results=[];
 const cases=[
  ["/__diag-status","нейтральный контроль"],
  ["/__diag-health-alias","рабочий alias"],
  ["/health","исходный путь"],
  ["/HEALTH","верхний регистр"],
  ["/Health","смешанный регистр"],
  ["/%68ealth","percent-encoded первая буква"],
  ["/he%61lth","percent-encoded середина"],
  ["/health?probe=1","health с query string"],
  ["/healthz","healthz"],
  ["/health-check","health-check"],
  ["/api/health","api/health"]
 ];
 for(const [path,name] of cases){
  results.push(await fetchTest(path,"fetch → "+name));
  results.push(await xhrTest(path,"XHR → "+name));
 }
 for(const [path,name] of [["/health","health"],["/__diag-status","нейтральный контроль"]]){
  results.push(await fetchTest(path,"fetch HEAD → "+name,"HEAD"));
  results.push(await xhrTest(path,"XHR HEAD → "+name,"HEAD"));
 }
 results.push(await iframeTest("/health","iframe → health"));
 results.push(await iframeTest("/__diag-status","iframe → нейтральный контроль"));
 results.push(await fetchTest("/__diag-fetch","fetch → эта же страница (контроль)"));
 resultText=JSON.stringify({environment:env,results},null,2);
 out.textContent=resultText;
 copyBtn.disabled=false;
 const copied=await copyResult();
 copyStatus.textContent=copied?"Результат автоматически скопирован.":"Автокопирование заблокировано браузером — нажми «Скопировать результат».";
 btn.disabled=false;
});
</script></html>`);
  res.on("finish", () => console.log(JSON.stringify({
    event: "fetch_diagnostic_page_response",
    diagnosticId,
    status: res.statusCode,
    elapsedMs: Date.now() - started,
    completedAt: new Date().toISOString()
  })));
});

app.listen(port, "0.0.0.0", () => {
  console.log(`VoiceLink backend listening on port ${port}`);
});
