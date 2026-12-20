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
} from "./onesignal.js?v=9";
import {
  createPairwiseInvitation,
  parsePairwiseInvitationPackage,
  issuePairwisePushPermissions,
  loadMyPairwiseContacts,
} from "./pairwise-identity-client.mjs?v=3";
import {
  decodePairwiseInvitationInput,
  encodePairwiseInvitationUrl,
  resolveRedeemedPairwiseContact
} from "./pairwise-invitation-flow-v2.mjs?v=3";
import {
  savePairwiseContact,
  getPairwiseContact,
  listPairwiseContacts,
  deletePairwiseContact,
  savePairwisePushPermission
} from "./local-store.js?v=43";
import { sendPairwisePushEvent } from "./pairwise-push-client.mjs?v=2";

const $ = id => document.getElementById(id);
const supabase = getSupabaseClient();
let identity = null;
let registeredDeviceKey = null;
let deviceRegistrationPromise = null;

function setStatus(message) {
  $("status").textContent = String(message);
}
function showError(error) {
  setStatus("Ошибка: " + (error?.message || String(error)));
}
async function saveTestPairwiseContact(contact, stage) {
  try {
    return await savePairwiseContact(contact);
  } catch (error) {
    const details = {
      stage,
      keys: contact && typeof contact === "object" ? Object.keys(contact) : [],
      surrogateType: typeof contact?.contact_surrogate,
      surrogateLength: typeof contact?.contact_surrogate === "string" ? contact.contact_surrogate.length : null,
      surrogateHex: typeof contact?.contact_surrogate === "string" && /^[0-9a-f]+$/i.test(contact.contact_surrogate),
      contextType: typeof contact?.conversation_context,
      contextLength: typeof contact?.conversation_context === "string" ? contact.conversation_context.length : null,
      contextHex: typeof contact?.conversation_context === "string" && /^[0-9a-f]+$/i.test(contact.conversation_context),
      invitationHashLength: typeof contact?.invitation_key_hash === "string" ? contact.invitation_key_hash.length : null,
      sharedSecretLength: typeof contact?.shared_secret === "string" ? contact.shared_secret.length : null,
      displayNameType: typeof contact?.display_name
    };
    throw new Error((error?.message || String(error)) + " [" + JSON.stringify(details) + "]");
  }
}
function parseInvitationInput(value) {
  const input = String(value || "").trim();
  if (!input) throw new Error("Вставьте ссылку или JSON-пакет приглашения.");
  if (/^https:\/\//i.test(input)) return decodePairwiseInvitationInput(input);
  return parsePairwiseInvitationPackage(JSON.parse(input));
}
function encodePackageForDisplay(pkg) {
  const bytes = new TextEncoder().encode(JSON.stringify(pkg));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function waitForPushWorkerBuild(expectedBuild, timeoutMs = 30000) {
  const registration = await navigator.serviceWorker.ready;
  await registration.update().catch(() => {});
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const worker = registration.active;
    if (worker?.state === "activated") {
      const status = await new Promise(resolve => {
        let settled = false;
        let timer;
        const finish = value => {
          if (settled) return;
          settled = true;
          navigator.serviceWorker.removeEventListener("message", onMessage);
          clearTimeout(timer);
          resolve(value);
        };
        const onMessage = event => {
          if (event.data?.type === "VL_SW_STATUS" && event.data?.requestRole === "pairwise-push-e2e") finish(event.data);
        };
        timer = setTimeout(() => finish(null), 1000);
        navigator.serviceWorker.addEventListener("message", onMessage);
        worker.postMessage({ type: "VL_GET_SW_STATUS", role: "pairwise-push-e2e" });
      });
      if (status?.workerBuild === expectedBuild) return status;
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error("Expected push Service Worker " + expectedBuild + " did not become active.");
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
  if (registeredDeviceKey !== registrationKey) {
    if (!deviceRegistrationPromise) {
      deviceRegistrationPromise = registerOneSignalDevice(subscriptionId)
        .then(() => { registeredDeviceKey = registrationKey; })
        .finally(() => { deviceRegistrationPromise = null; });
    }
    await deviceRegistrationPromise;
  }
  const workerStatus = await waitForPushWorkerBuild("2026-12-19-push-receipt-journal-2");
  $("device").textContent = "Устройство зарегистрировано · Service Worker " + workerStatus.workerBuild + ". Subscription ID не раскрывается.";
  $("identity").textContent = "Анонимная сессия готова · UUID заканчивается на " + identity.user_id.slice(-8);
  return identity;
}

async function refreshPairwiseContacts() {
  await ensureDeviceRegistered(false);
  const remoteContacts = await loadMyPairwiseContacts(supabase);
  for (const row of remoteContacts) {
    const existing = await getPairwiseContact(row.contact_surrogate);
    await saveTestPairwiseContact({
      contact_surrogate: row.contact_surrogate,
      conversation_context: row.conversation_context,
      display_name: existing?.display_name || "Pairwise contact",
      shared_secret: row.shared_secret,
      local_is_canonical_a: row.local_is_canonical_a,
      invitation_key_hash: row.invitation_key_hash
    }, "refresh");
  }
  let issued = 0;
  for (const contact of await listPairwiseContacts()) {
    if (contact.permission_ciphertext) continue;
    try {
      const permission_ciphertext = await issuePairwisePushPermissions(supabase, contact.contact_surrogate);
      await savePairwisePushPermission(contact.contact_surrogate, permission_ciphertext);
      issued++;
    } catch (error) {
      setStatus("Контакт " + contact.display_name + ": push-разрешение пока не получено (" +
        (error?.message || String(error)) + ").");
    }
  }
  await renderContacts();
  setStatus("Обновлено локально: " + remoteContacts.length + " pairwise-контактов; новых push-разрешений получено: " + issued + ".");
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
      setStatus("Локальная запись удалена. Локальная копия разрешения удалена вместе с контактом.");
    });
    row.append(title, meta, send, remove);
    host.append(row);
  }
}

async function readLatestReceivedPush() {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open("voicelink-push-events-v1", 2);
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains("events")) request.result.createObjectStore("events", { autoIncrement: true }); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Push journal open failed"));
  });
  try {
    const events = await new Promise((resolve, reject) => {
      const request = db.transaction("events", "readonly").objectStore("events").getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error || new Error("Push journal read failed"));
    });
    const item = events.at(-1);
    if (!item) return null;
    let payload = item.payload;
    if (typeof payload === "string") {
      try { payload = JSON.parse(payload); } catch { return null; }
    }
    const candidates = [payload?.custom?.a, payload?.data, payload?.additionalData, payload?.notification?.data];
    for (let data of candidates) {
      if (typeof data === "string") {
        try { data = JSON.parse(data); } catch { continue; }
      }
      if (data && typeof data === "object" && data.call_id) {
        return { call_id: data.call_id, event: data.event || "unknown", receivedAt: item.receivedAt };
      }
    }
    return null;
  } finally { db.close(); }
}

async function sendTestPush(contact) {
  const current = await ensureDeviceRegistered(false);
  const callId = crypto.randomUUID();
  await sendPairwisePushEvent({
    userId: current.user_id,
    permissionCiphertext: contact.permission_ciphertext,
    event: "new_message",
    callId,
    expiresAt: Date.now() + 120000,
    senderName: "Pairwise test"
  });
  setStatus("Тестовый push отправлен. Ожидается фактическая запись Service Worker. call_id: " + callId);
}

async function initialize() {
  navigator.serviceWorker.addEventListener("message", event => {
    if (event.data?.type === "VL_PUSH_PREPARE_NOTIFICATION") {
      event.ports?.[0]?.postMessage({ suppress: true });
      return;
    }
    if (event.data?.type !== "VL_PUSH_RECEIVED") return;
    void readLatestReceivedPush().then(received => {
      if (!received) {
        setStatus("Service Worker сообщил о push, но payload не найден в IndexedDB.");
        return;
      }
      setStatus("PUSH ПОЛУЧЕН Service Worker · " + received.event +
        " · call_id " + received.call_id + " · " +
        new Date(received.receivedAt).toLocaleTimeString() +
        ". Показ уведомления подавлен callback тестовой вкладки.");
    }).catch(error => setStatus("Push получен, но чтение журнала завершилось ошибкой: " +
      (error.message || String(error))));
  });
  try {
    identity = await getSupabaseIdentity();
    $("identity").textContent = "Анонимная сессия готова · UUID заканчивается на " + identity.user_id.slice(-8);
    $("device").textContent = "Push пока не готов. Нажмите «Разрешить push и зарегистрировать устройство».";
    const encoded = new URLSearchParams(location.hash.slice(1)).get("contact");
    if (encoded) $("invite-input").value = location.href;
    await renderContacts();
  } catch (error) {
    showError(error);
  }
}

$("enable-push").addEventListener("click", async () => {
  try {
    setStatus("Запрашиваю push-разрешение и регистрирую устройство…");
    await ensureDeviceRegistered(true);
    setStatus("Push-разрешение и серверная регистрация устройства подтверждены. Service Worker фиксирует полученные push.");
  } catch (error) { showError(error); }
});

$("create-invite").addEventListener("click", async () => {
  try {
    setStatus("Проверяю устройство и создаю pairwise-приглашение…");
    await ensureDeviceRegistered(false);
    const displayName = $("display-name").value.trim();
    const invitation = await createPairwiseInvitation(supabase, displayName ? { display_name: displayName } : {});
    const url = encodePairwiseInvitationUrl(
      new URL("/pairwise-v1-test.html", location.origin).href,
      invitation
    );
    $("invite-result").replaceChildren();
    const link = document.createElement("a");
    link.href = url;
    link.textContent = url;
    link.target = "_blank";
    link.rel = "noopener";
    $("invite-result").append(link);
    const copy = document.createElement("button");
    copy.className = "secondary";
    copy.textContent = "Скопировать ссылку";
    copy.addEventListener("click", async () => {
      await navigator.clipboard.writeText(url);
      setStatus("Pairwise-ссылка приглашения скопирована.");
    });
    $("invite-result").append(copy);
    setStatus("Pairwise-приглашение создано. Ссылка содержит только пакет приглашения, без UUID и Subscription ID.");
  } catch (error) { showError(error); }
});

$("redeem-invite").addEventListener("click", async () => {
  try {
    setStatus("Проверяю устройство и принимаю pairwise-приглашение…");
    await ensureDeviceRegistered(false);
    const invitation = parseInvitationInput($("invite-input").value);
    const contact = await resolveRedeemedPairwiseContact(
      supabase,
      invitation,
      invitation.display_name
    );
    await savePairwiseContact(contact);
    setStatus("Приглашение принято. Получаю разрешение для этого устройства…");
    const permission_ciphertext = await issuePairwisePushPermissions(supabase, contact.contact_surrogate);
    await savePairwisePushPermission(contact.contact_surrogate, permission_ciphertext);
    await refreshPairwiseContacts();
    history.replaceState({}, "", location.pathname);
    setStatus("Приглашение принято; разрешение этого устройства сохранено в IndexedDB. Surrogate …" +
      contact.contact_surrogate.slice(-8) + ".");
  } catch (error) { showError(error); }
});

$("refresh-contacts").addEventListener("click", () => refreshPairwiseContacts().catch(showError));

initialize();
