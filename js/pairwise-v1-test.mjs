import {
  getSupabaseClient,
  getSupabaseIdentity
} from "./supabase-client.js?v=19";
import {
  enableOneSignalPush,
  getOptionalOneSignalSubscriptionId,
  loginOneSignalUser,
  getOneSignalPushDiagnostics
} from "./onesignal.js?v=9";
import {
  createPairwiseInvitation,
  parsePairwiseInvitationPackage
} from "./pairwise-identity-client.mjs?v=13";
import {
  decodePairwiseInvitationInput,
  encodePairwiseInvitationUrl,
  resolveRedeemedPairwiseContact
} from "./pairwise-invitation-flow-v2.mjs?v=12";
import {
  savePairwiseContact,
  listPairwiseContacts,
  getPairwiseContact,
  saveIssuedPairwiseInvitation,
  listIssuedPairwiseInvitations,
  deletePairwiseContact,
  savePairwisePushPermission
} from "./local-store.js?v=63";
import { sendPairwisePushEvent } from "./pairwise-push-client.mjs?v=2";
import { fetchPairwiseInboxV2, queueAndSubmitPairwiseMessageV2 } from "./pairwise-inbox-client-v2.mjs?v=22";
import { decryptPairwiseEnvelopeV2 } from "./pairwise-envelope-v2.mjs?v=3";

const $ = id => document.getElementById(id);
const supabase = getSupabaseClient();
let identity = null;
let createdInvitation = null;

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

async function ensureIdentity() {
  identity = await getSupabaseIdentity();
  await loginOneSignalUser(identity.user_id);
  $("identity").textContent = "Анонимная сессия готова · UUID заканчивается на " + identity.user_id.slice(-8);
  return identity;
}

async function ensurePushReady(requestPermission = false) {
  const subscriptionId = requestPermission ? await enableOneSignalPush() : await getOptionalOneSignalSubscriptionId();
  await ensureIdentity();
  if (!subscriptionId) {
    const diagnostics = await getOneSignalPushDiagnostics();
    throw new Error("Нет активной OneSignal-подписки. Разрешение: " + diagnostics.permission + ".");
  }
  const workerStatus = await waitForPushWorkerBuild("2026-12-22-random-contact-alias-3");
  $("device").textContent = "Push готов · Subscription ID остаётся локальным до одноразового обмена. Service Worker " + workerStatus.workerBuild + ".";
  return { identity, subscriptionId };
}

async function collectInboxPushPermissions() {
  const contacts = await listPairwiseContacts();
  if (!contacts.length) return 0;
  const rows = await fetchPairwiseInboxV2(supabase, contacts, "-1", 500);
  let stored = 0;
  for (const row of rows) {
    if (typeof row.push_permission_ciphertext !== "string" || !row.push_permission_ciphertext) continue;
    await savePairwisePushPermission(row.sender_surrogate, row.push_permission_ciphertext);
    stored++;
  }
  return stored;
}

const processedContactLinkedSurrogates = new Set();
async function restoreLinkedPairwiseContactsFromInbox() {
  const issued = await listIssuedPairwiseInvitations();
  const ids = [...new Set(issued.map(item => item?.invitation_id).filter(value =>
    typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value)))];
  if (!ids.length) return 0;
  const known = new Set(ids);
  const rows = await fetchPairwiseInboxV2(supabase, [], "-1", 500);
  let restored = 0;
  for (const row of rows) {
    if (processedContactLinkedSurrogates.has(row.sender_surrogate) ||
        await getPairwiseContact(row.sender_surrogate)) continue;
    let match = null;
    for (const secret of ids) {
      for (const localIsCanonicalA of [false, true]) {
        try {
          const message = await decryptPairwiseEnvelopeV2({
            sharedSecret: secret,
            localIsCanonicalA,
            envelope: { v: row.payload.v, data: row.payload.data }
          });
          const keys = Object.keys(message.body || {}).sort();
          if (message.type === "PAIRWISE_CONTACT_LINKED" &&
              keys.length === 1 && keys[0] === "invitation_id" &&
              known.has(message.body.invitation_id)) {
            match = { secret, localIsCanonicalA };
            break;
          }
        } catch {}
      }
      if (match) break;
    }
    if (!match) continue;
    await saveTestPairwiseContact({
      contact_surrogate: row.sender_surrogate,
      shared_secret: match.secret,
      local_is_canonical_a: match.localIsCanonicalA
    }, "contact-linked-inbox");
    processedContactLinkedSurrogates.add(row.sender_surrogate);
    restored++;
  }
  return restored;
}

async function refreshPairwiseContacts() {
  await ensureIdentity();
  const restored = await restoreLinkedPairwiseContactsFromInbox();
  const receivedPermissions = await collectInboxPushPermissions();
  await renderContacts();
  const contacts = await listPairwiseContacts();
  setStatus("Обновлено локально: " + contacts.length + " pairwise-контактов; новых связей из Inbox: " + restored + "; получено разрешений из payload: " + receivedPermissions + ".");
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
    send.disabled = false;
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
  const current = await ensureIdentity();
  let latest = await getPairwiseContact(contact.contact_surrogate);
  if (!latest) throw new Error("Локальный pairwise-контакт не найден.");
  if (!latest.push_bootstrap_sent_at) {
    const subscriptionId = await getOptionalOneSignalSubscriptionId();
    if (subscriptionId) {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      if (sessionError || !sessionData?.session?.access_token) throw new Error("Нет активной Auth-сессии для push bootstrap.");
      await queueAndSubmitPairwiseMessageV2(
        supabase, latest, "text",
        { text: "Push bootstrap handshake", message_id: crypto.randomUUID() },
        null,
        { subscriptionId, accessToken: sessionData.session.access_token }
      );
      latest = await getPairwiseContact(contact.contact_surrogate);
    }
  }
  if (!latest?.permission_ciphertext) {
    setStatus("Первое pairwise-сообщение с зашифрованным Push ID отправлено. Получатель должен обновить Inbox, чтобы выдать обратное разрешение.");
    return;
  }
  const callId = crypto.randomUUID();
  await sendPairwisePushEvent({
    userId: current.user_id,
    permissionCiphertext: latest.permission_ciphertext,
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
    $("device").textContent = "Push пока не готов. Нажмите «Разрешить push».";
    const encoded = new URLSearchParams(location.hash.slice(1)).get("contact");
    if (encoded) $("invite-input").value = location.href;
    await renderContacts();
  } catch (error) {
    showError(error);
  }
}

$("enable-push").addEventListener("click", async () => {
  try {
    setStatus("Запрашиваю push-разрешение…");
    await ensurePushReady(true);
    setStatus("Push-разрешение готово. Subscription ID будет передан только через одноразовый зашифрованный обмен.");
  } catch (error) { showError(error); }
});

$("create-invite").addEventListener("click", async () => {
  try {
    setStatus("Создаю pairwise-приглашение…");
    await ensureIdentity();
    const displayName = $("display-name").value.trim();
    const subscriptionId = await getOptionalOneSignalSubscriptionId();
    const invitation = await createPairwiseInvitation(supabase, { display_name: displayName || undefined, subscription_id: subscriptionId });
    createdInvitation = invitation;
    await saveIssuedPairwiseInvitation(invitation.invitation_id);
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
    setStatus("Принимаю pairwise-приглашение…");
    await ensureIdentity();
    const invitation = parseInvitationInput($("invite-input").value);
    createdInvitation = invitation;
    const contact = await resolveRedeemedPairwiseContact(
      supabase,
      invitation,
      invitation.display_name
    );
    await saveIssuedPairwiseInvitation(invitation.invitation_id);
    if (!contact.shared_secret) throw new Error("existing_pairwise_contact_not_found_locally");
    await saveTestPairwiseContact(contact, "redeemed-contact");
    const subscriptionId = await getOptionalOneSignalSubscriptionId();
    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    if (sessionError || !sessionData?.session?.access_token) throw new Error("Нет активной Auth-сессии для contact-linked Inbox message.");
    await queueAndSubmitPairwiseMessageV2(supabase, contact, "PAIRWISE_CONTACT_LINKED", {
      invitation_id: invitation.invitation_id
    }, null, subscriptionId ? { subscriptionId, accessToken: sessionData.session.access_token } : null);
    setStatus("Приглашение принято; уведомление о связывании отправлено через Inbox.");
    await refreshPairwiseContacts();
    history.replaceState({}, "", location.pathname);
    setStatus("Приглашение принято; входящее Push-разрешение сохранено в IndexedDB. Surrogate …" +
      contact.contact_surrogate.slice(-8) + ".");
  } catch (error) { showError(error); }
});

$("refresh-contacts").addEventListener("click", () => refreshPairwiseContacts().catch(showError));

initialize();
