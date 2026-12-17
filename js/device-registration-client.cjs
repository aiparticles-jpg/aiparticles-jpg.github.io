"use strict";

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BACKEND_URL = "https://signal-backend-9tai.onrender.com";

async function registerDeviceWithAttestation({ supabase, subscriptionId, fetchImpl = fetch, backendUrl = BACKEND_URL }) {
  if (!UUID_V4_RE.test(String(subscriptionId || ""))) {
    throw new TypeError("OneSignal Subscription ID is invalid.");
  }
  if (!supabase?.auth?.getSession || typeof supabase.rpc !== "function") {
    throw new TypeError("A Supabase authenticated client is required.");
  }
  const { data, error } = await supabase.auth.getSession();
  if (error) throw new Error("Не удалось получить Supabase session: " + error.message);
  const session = data?.session;
  if (!session?.access_token || !UUID_V4_RE.test(String(session.user?.id || "")) || session.user?.is_anonymous !== true) {
    throw new Error("Для регистрации устройства требуется действующая анонимная Supabase session.");
  }

  let response;
  try {
    response = await fetchImpl(backendUrl.replace(/\/+$/, "") + "/v1/register-device", {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + session.access_token,
        "Content-Type": "application/json",
        "Accept": "application/json"
      },
      body: JSON.stringify({ subscription_id: subscriptionId }),
      cache: "no-store"
    });
  } catch (error) {
    const failure = new Error("Не удалось связаться с сервером регистрации устройства: " + (error?.message || String(error)));
    failure.name = error?.name || "TypeError";
    throw failure;
  }

  let result = {};
  try { result = await response.json(); } catch {}
  if (!response.ok || result.ok !== true || typeof result.attestation !== "string") {
    const messages = {
      invalid_access_token: "Supabase session недействительна. Повторите попытку.",
      invalid_subscription_id: "OneSignal не выдал корректный Subscription ID.",
      subscription_not_found: "Сервер не нашёл эту OneSignal-подписку.",
      subscription_owner_mismatch: "OneSignal-подписка не связана с текущей идентичностью VoiceLink.",
      registration_not_configured: "Сервер регистрации устройства ещё не настроен.",
      supabase_unavailable: "Supabase Auth временно недоступен.",
      onesignal_unavailable: "OneSignal временно недоступен."
    };
    throw new Error(messages[result.error] || "Сервер не подтвердил регистрацию устройства (HTTP " + response.status + ").");
  }

  const { data: registered, error: registrationError } = await supabase.rpc(
    "register_device_attestation",
    { p_attestation: result.attestation }
  );
  if (registrationError) {
    throw new Error("Supabase отклонил подтверждение регистрации устройства: " + registrationError.message);
  }
  if (registered?.ok !== true || registered?.registered !== true) {
    throw new Error("Supabase не подтвердил сохранение регистрации устройства.");
  }
  return Object.freeze({ registered: true, issued_at: result.issued_at, expires_at: result.expires_at });
}

module.exports = { registerDeviceWithAttestation, BACKEND_URL };
