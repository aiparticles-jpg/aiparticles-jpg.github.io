"use strict";

const crypto = require("crypto");
const express = require("express");
const { validatePushPermissionRequest } = require("./push-permission");

const app = express();
const port = Number(process.env.PORT) || 3000;
const APP_ID = "6eba7e51-55f4-4230-b78b-70c6dd293054";
const ALLOWED_ORIGIN = "https://aiparticles-jpg.github.io";
const WINDOW_MS = 60_000;
const IDEMPOTENCY_TTL_MS = 120_000;
const RECIPIENT_MESSAGE_LIMIT = 5;
const RECIPIENT_OTHER_LIMIT = 2;
const idempotencyCache = new Map();
const rateCache = new Map();

app.disable("x-powered-by");
app.use(express.json({ limit: "16kb", strict: true }));

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin === ALLOWED_ORIGIN) {
    res.setHeader("Access-Control-Allow-Origin", ALLOWED_ORIGIN);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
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
    case "call_cancelled": return "Входящий вызов отменён.";
    case "call_ignored": return "Вызов отклонён.";
    case "call_ended": return "Звонок завершён.";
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
        sender_id: event.sender_surrogate,
        call_id: event.call_id,
        expires_at: event.expires_at,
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

app.get("/health", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.status(200).json({ ok: true, service: "voicelink-pairwise-push" });
});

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

  const ipAllowed = rateLimit("ip:" + ip, ipLimit, WINDOW_MS, now);
  const userAllowed = rateLimit("user:" + event.user_id, userLimit, WINDOW_MS, now);
  const recipientAllowed = rateLimitSliding(
    "recipient:" + event.recipient_subscription_id + ":" + recipientCategory,
    recipientLimit,
    WINDOW_MS,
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
    const status = error.status === 401 || error.status === 403 ? 502 :
      error.status === 429 || error.status >= 500 ? 503 : 502;
    console.error(JSON.stringify({
      timestamp: new Date().toISOString(),
      status: error.status || null,
      event_type: event.event,
      category: error.category || "internal"
    }));
    return res.status(status).json({
      ok: false,
      error: error.category === "configuration" ? "push_permission_not_configured" : "push_unavailable"
    });
  }
});

app.listen(port, () => console.log("VoiceLink pairwise push service listening on " + port));
