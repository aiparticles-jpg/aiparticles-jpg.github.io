import {
  getSupabaseClient,
  getSupabaseIdentity,
  registerOneSignalDevice
} from "./supabase-client.js?v=18";
import {
  enableOneSignalPush,
  getOptionalOneSignalSubscriptionId,
  loginOneSignalUser,
  getOneSignalPushDiagnostics
} from "./onesignal.js?v=12";
import {
  createPairwiseInvitation,
  parsePairwiseInvitationPackage,
  redeemPairwiseInvitation,
  issuePairwisePushPermissions,
  loadMyPairwisePushPermissions,
  loadMyPairwiseContacts,
  hashPairwiseInvitationId
} from "./pairwise-identity-client.mjs?v=1";
import {
  createIssuedInvitation,
  listIssuedInvitations,
  savePairwiseContact,
  getPairwiseContact,
  listPairwiseContacts,
  savePairwisePushPermission,
  deletePairwiseContact
} from "./local-store.js?v=36";

const $ = id => document.getElementById(id);
const supabase = getSupabaseClient();
let identity = null;
let registeredDevice = null;
let deviceRegistrationPromise = null;

function setStatus(message) {
  $("status").textContent = String(message);
}
function showError(error) {
  setStatus("Ошибка: " + (error?.message || String(error)));
}
function encodePackage(pkg) {
  const bytes = new TextEncoder().encode(JSON.stringify(pkg));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function decodePackage(encoded) {
  const padded = encoded.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - encoded.length % 4) % 4);
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0));
  return parsePairwiseInvitationPackage(JSON.parse(new TextDecoder().decode(bytes)));
}
function parseInviteInput(value) {
  const input = value.trim();
  if (!input) throw new Error("Вставьте ссылку или пакет приглашения.");
  if (/^https?:\/\//i.test(input)) {
    const url = new URL(input);
    const encoded = url.searchParams.get("invite");
    if (!encoded) throw new Error("В ссылке нет параметра invite.");
    return decodePackage(encoded);
  }
  if (/^[A-Za-z0-9_-]{43}$/.test(input)) return input;
  return parsePairwiseInvitationPackage(JSON.parse(input));
}
async function ensureDeviceRegistered(requestPermission = false) {
  let subscriptionId = null;
  if (requestPermission) subscriptionId = await enableOneSignalPush();
  identity = await getSupabaseIdentity();
  await loginOneSignalUser(identity.user_id);
  if (!subscriptionId) subscriptionId = await getOptionalOneSignalSubscriptionId();
  if (!subscriptionId) {
    const diagnostics = await getOneSignalPushDiagnostics();
    throw new Error("Нет активной OneSignal-подписки. Разрешение: " + diagnostics.permission + ".");
  }
  const registrationKey = identity.user_id + ":" + subscriptionId;
  if (registeredDevice !== registrationKey) {
    if (!deviceRegistrationPromise) {
      deviceRegistrationPromise = registerOneSignalDevice(subscriptionId)
        .then(() => { registeredDevice = registrationKey; })
        .finally(() => { deviceRegistrationPromise = null; });
    }
    await deviceRegistrationPromise;
  }
  if ("serviceWorker" in navigator) {
    const registration = await navigator.serviceWorker.getRegistration("/");
    if (registration) {
      await registration.update();
      const installing = registration.installing;
      if (installing) {
        await new Promise(resolve => {
          if (installing.state === "activated" || installing.state === "redundant") return resolve();
          installing.addEventListener("statechange", () => {
            if (installing.state === "activated" || installing.state === "redundant") resolve();
          });
        });
      }
    }
  }
  $("device").textContent = "Устройство зарегистрировано, Service Worker обновлён. Subscription ID скрыт.";
  $("identity").textContent = "Анонимная сессия готова · UUID заканчивается на " + identity.user_id.slice(-8);
  return identity;
}
async function refreshPairwiseContacts() {
  await ensureDeviceRegistered(false);
  const data = await loadMyPairwiseContacts(supabase);
  const issuedInvitations = await listIssuedInvitations();
  const issuedSecretsByHash = new Map();
  for (const invitation of issuedInvitations) {
    if (typeof invitation.secret !== "string") continue;
    issuedSecretsByHash.set(await hashPairwiseInvitationId(invitation.secret), invitation.secret);
  }

  for (const row of data) {
    const existing = await getPairwiseContact(row.contact_surrogate);
    const matchedSecret = row.invitation_key_hash
      ? issuedSecretsByHash.get(row.invitation_key_hash)
      : null;
    const sharedSecret = existing?.shared_secret || matchedSecret || undefined;
    await savePairwiseContact({
      contact_surrogate: row.contact_surrogate,
      conversation_context: row.conversation_context,
      local_is_canonical_a: row.local_is_canonical_a,
      invitation_key_hash: row.invitation_key_hash,
      ...(sharedSecret ? { shared_secret: sharedSecret } : {}),
      display_name: existing?.display_name || "Pairwise contact"
    });
  }

  const permissions = await loadMyPairwisePushPermissions(supabase);
  for (const item of permissions) {
    await savePairwisePushPermission(item.contact_surrogate, item.permission_ciphertext);
  }
  await renderContacts();
  setStatus("Обновлено: " + data.length + " pairwise-контактов, " + permissions.length + " направленных push-разрешений.");
}
async function renderContacts() {
  const contacts = await listPairwiseContacts();
  const host = $("contacts");
  host.replaceChildren();
  if (!contacts.length) {
    host.textContent = "Пока нет локальных pairwise-контактов.";
    return;
  }
  for (const contact of contacts) {
    const row = document.createElement("div");
    row.className = "contact";
    const title = document.createElement("strong");
    title.textContent = contact.display_name || "Pairwise contact";
    const meta = document.createElement("div");
    meta.className = "muted";
    meta.textContent = "Surrogate …" + contact.contact_surrogate.slice(-8) +
      (contact.permission_ciphertext ? " · push готов" : " · push-разрешение ещё не загружено");
    const send = document.createElement("button");
    send.textContent = "Отправить тестовый push";
    send.disabled = !contact.permission_ciphertext;
    send.addEventListener("click", () => sendTestPush(contact).catch(showError));
    const remove = document.createElement("button");
    remove.className = "danger";
    remove.textContent = "Удалить локально";
    remove.addEventListener("click", async () => {
      await deletePairwiseContact(contact.contact_surrogate);
      await renderContacts();
      setStatus("Локальная запись удалена. Серверное направленное разрешение не отзывалось.");
    });
    row.append(title, meta, send, remove);
    host.append(row);
  }
}
function waitForWorkerMessage(type, predicate, timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      navigator.serviceWorker.removeEventListener("message", onMessage);
      reject(new Error("Тайм-аут ожидания Service Worker: " + type));
    }, timeoutMs);
    function onMessage(event) {
      if (event.data?.type !== type || !predicate(event.data)) return;
      clearTimeout(timer);
      navigator.serviceWorker.removeEventListener("message", onMessage);
      resolve(event.data);
    }
    navigator.serviceWorker.addEventListener("message", onMessage);
  });
}
async function configureSilentPushReceiverTest(callId) {
  const registration = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_, reject) => setTimeout(() => reject(
      new Error("Service Worker не активировался после инициализации OneSignal за 15 секунд.")
    ), 15000))
  ]);
  const worker = navigator.serviceWorker.controller || registration.active;
  if (!worker) throw new Error("Service Worker не активен; нельзя включить режим получения push без показа.");
  const configured = waitForWorkerMessage("VL_PUSH_RECEIVER_TEST_CONFIGURED", data => data.call_id === callId);
  worker.postMessage({
    type: "VL_SET_PUSH_RECEIVER_TEST",
    value: { call_id: callId, expires_at: Date.now() + 600000 }
  });
  await configured;
}
async function sendTestPush(contact) {
  const current = await ensureDeviceRegistered(false);
  const now = Date.now();
  const callId = crypto.randomUUID();
  const response = await fetch("https://signal-backend-9tai.onrender.com/v2/push", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      v: 2,
      user_id: current.user_id,
      timestamp: now,
      event: "new_message",
      call_id: callId,
      permission: contact.permission_ciphertext,
      expires_at: now + 120000,
      sender_name: "Pairwise test"
    })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error("Render /v2/push вернул HTTP " + response.status + ": " + (result.error || "unknown"));
  setStatus("Тестовый push отправлен. На принимающем устройстве Service Worker зафиксирует получение без показа уведомления. call_id: " + callId);
}
async function initialize() {
  window.__vlPushAcks = [];
  navigator.serviceWorker.addEventListener("message", event => {
    if (event.data?.type === "VL_PUSH_TEST_RECEIVED") {
      window.__vlPushAcks.push(event.data);
      setStatus("PUSH ПОЛУЧЕН Service Worker · " + event.data.event +
        " · call_id " + event.data.call_id + " · " +
        new Date(event.data.received_at).toLocaleTimeString() +
        ". showNotification не вызывался.");
    }
    if (event.data?.type === "VL_PUSH_TEST_RECEIVER_ERROR") {
      setStatus("ОШИБКА сохранения полученного push в IndexedDB · call_id " +
        event.data.call_id + " · " + event.data.error);
    }
  });
  try {
    identity = await getSupabaseIdentity();
    $("identity").textContent = "Анонимная сессия готова · UUID заканчивается на " + identity.user_id.slice(-8);
    $("device").textContent = "Push пока не готов. Нажмите «Разрешить push и зарегистрировать устройство».";
    const params = new URLSearchParams(location.search);
    const invite = params.get("invite");
    if (invite) $("invite-input").value = decodePackage(invite) && JSON.stringify(decodePackage(invite), null, 2);
    await renderContacts();
  } catch (error) {
    showError(error);
  }
}

$("enable-push").addEventListener("click", async () => {
  try {
    setStatus("Запрашиваю push-разрешение и регистрирую устройство…");
    await ensureDeviceRegistered(true);
    await configureSilentPushReceiverTest("*");
    setStatus("Push-разрешение и серверная регистрация устройства подтверждены. Тихий приём push включён на 10 минут; уведомления не показываются.");
  } catch (error) { showError(error); }
});

$("create-invite").addEventListener("click", async () => {
  try {
    setStatus("Проверяю устройство и создаю серверное приглашение…");
    await ensureDeviceRegistered(false);
    const displayName = $("display-name").value.trim();
    const pkg = await createPairwiseInvitation(supabase, displayName ? { display_name: displayName } : {});
    await createIssuedInvitation({
      id: pkg.invitation_id,
      secret: pkg.invitation_id,
      created_at: Date.now(),
      max_activations: 1,
      local_contact_name: displayName
    });
    const url = new URL("/pairwise-v1-test.html", location.origin);
    url.searchParams.set("invite", encodePackage(pkg));
    $("invite-result").replaceChildren();
    const link = document.createElement("a");
    link.href = url.href;
    link.textContent = url.href;
    link.target = "_blank";
    link.rel = "noopener";
    $("invite-result").append(link);
    const copy = document.createElement("button");
    copy.className = "secondary";
    copy.textContent = "Скопировать ссылку";
    copy.addEventListener("click", async () => {
      await navigator.clipboard.writeText(url.href);
      setStatus("Ссылка приглашения скопирована.");
    });
    $("invite-result").append(copy);
    setStatus("Приглашение создано на сервере. В ссылке нет UUID и Subscription ID.");
  } catch (error) { showError(error); }
});

$("redeem-invite").addEventListener("click", async () => {
  try {
    setStatus("Проверяю устройство и принимаю приглашение…");
    await ensureDeviceRegistered(false);
    const pkg = parseInviteInput($("invite-input").value);
    const redeemed = await redeemPairwiseInvitation(supabase, pkg);
    const displayName = typeof pkg === "object" ? pkg.display_name : undefined;
    await savePairwiseContact({
      contact_surrogate: redeemed.contact_surrogate,
      conversation_context: redeemed.conversation_context,
      display_name: displayName || "Pairwise contact",
      shared_secret: pkg.invitation_id,
      invitation_key_hash: redeemed.invitation_key_hash
    });
    setStatus("Приглашение принято. Выпускаю два направленных push-разрешения…");
    await issuePairwisePushPermissions(supabase, redeemed.contact_surrogate);
    await refreshPairwiseContacts();
    history.replaceState({}, "", location.pathname);
    setStatus("Приглашение принято; оба направления push-разрешений сохранены на сервере. Суррогат …" +
      redeemed.contact_surrogate.slice(-8) + ".");
  } catch (error) { showError(error); }
});

$("refresh-contacts").addEventListener("click", () => refreshPairwiseContacts().catch(showError));

initialize();
