import { encryptSupabaseMessage, decryptSupabaseMessage, fingerprintSupabaseSharedSecret } from "./supabase-protocol.mjs?v=2";
import { enqueueSupabaseOutboxMessage, listSupabaseOutboxMessages, saveSupabaseOutboxEnvelope, deleteSupabaseOutboxMessage } from "./local-store.js?v=28";
import { registerDeviceWithAttestation } from "./device-registration-client.mjs?v=1";

const SUPABASE_URL = "https://lcmccpecmtnqknthtijl.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_GEu1s4k6b44_2km0_9w1gw_3RuiN_S9";
const STORAGE_KEY = "voicelink-supabase-auth-v1";

let client;
const outboxFlushFallbacks = new Map();
const decodeInvitationId = value => Uint8Array.from(atob(value.replaceAll("-","+").replaceAll("_","/")+"=".repeat((4-value.length%4)%4)), c => c.charCodeAt(0));

export function getSupabaseClient() {
  if (client) return client;
  const createClient = globalThis.supabase?.createClient;
  if (typeof createClient !== "function") {
    throw new Error("Не загрузилась библиотека Supabase. Проверьте соединение и обновите страницу.");
  }
  client = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    auth: {
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
      storageKey: STORAGE_KEY
    },
    realtime: {
      params: { eventsPerSecond: 10 }
    }
  });
  return client;
}

/** The one VoiceLink identity is the server-assigned Supabase Anonymous Auth UUID. */
export async function getSupabaseIdentity() {
  const supabase = getSupabaseClient();
  let { data, error } = await supabase.auth.getSession();
  if (error) throw new Error("Не удалось получить Supabase Auth session: " + error.message);
  let session = data?.session;

  if (!session) {
    ({ data, error } = await supabase.auth.signInAnonymously());
    if (error) throw new Error("Не удалось создать анонимную Supabase Auth session: " + error.message);
    session = data?.session;
  }

  if (!session?.user?.id || session.user.is_anonymous !== true) {
    throw new Error("Supabase вернул сессию без анонимного Auth UUID.");
  }
  return { user_id: session.user.id.toLowerCase() };
}

/** Verify the current browser's OneSignal subscription against its anonymous Supabase identity. */
export async function registerOneSignalDevice(subscriptionId) {
  return registerDeviceWithAttestation({
    supabase: getSupabaseClient(),
    subscriptionId
  });
}

/** Upload one bounded snapshot of the current application and Service Worker logs. */
export async function submitSupabaseDiagnosticSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw new TypeError("Диагностический снимок должен быть объектом.");
  }
  const appLog = typeof snapshot.app_log === "string" ? snapshot.app_log : "";
  const serviceWorkerLog = typeof snapshot.service_worker_log === "string" ? snapshot.service_worker_log : "";
  if (appLog.length > 60000 || serviceWorkerLog.length > 60000) {
    throw new RangeError("Диагностический журнал превышает допустимый размер.");
  }
  const identity = await getSupabaseIdentity();
  const supabase = getSupabaseClient();
  const row = {
    user_id: identity.user_id,
    captured_at: typeof snapshot.captured_at === "string" ? snapshot.captured_at : new Date().toISOString(),
    app_version: typeof snapshot.app_version === "string" ? snapshot.app_version.slice(0, 80) : null,
    metadata: snapshot.metadata && typeof snapshot.metadata === "object" && !Array.isArray(snapshot.metadata)
      ? snapshot.metadata : {},
    app_log: appLog,
    service_worker_log: serviceWorkerLog
  };
  const { data, error } = await supabase.from("diagnostic_sessions")
    .insert(row)
    .select("id,created_at")
    .single();
  if (error) throw new Error("Supabase не сохранил диагностическую сессию: " + error.message);
  if (!data || data.id == null) throw new Error("Supabase не вернул идентификатор диагностической сессии.");
  return { id: String(data.id), created_at: data.created_at || null };
}

/**
 * Creates a server-side one-time invitation route. The raw 256-bit ID is
 * returned to the caller for inclusion in the invitation package; PostgreSQL
 * stores only its SHA-256 digest. The recipient redeems it through
 * submitSupabaseInvitationAcceptance(), which creates the contact link and
 * enqueues the first encrypted Supabase inbox message.
 */
export async function createSupabaseInvitation(invitationId) {
  if (typeof invitationId !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(invitationId) ||
      decodeInvitationId(invitationId).length !== 32) {
    throw new TypeError("A raw 256-bit Base64URL invitation ID is required.");
  }
  const identity = await getSupabaseIdentity();
  const supabase = getSupabaseClient();
  const { error } = await supabase.rpc("create_invitation", { p_invitation_id: invitationId });
  if (error) throw new Error("Не удалось зарегистрировать одноразовое приглашение Supabase: " + error.message);
  return { user_id: identity.user_id };
}


/**
 * Redeem a contact invitation and enqueue the first encrypted Supabase inbox
 * message. Sender identity is derived from the authenticated Supabase session.
 */
function supabaseOutboxDedupeKey(type, body) {
  const id = body?.message_id ||
    (type === "rotation_response" ? body?.rotation_id : null) ||
    (type === "key_recovery" ? body?.recovery_id : null) ||
    (["hello", "answer", "cancel", "reject"].includes(type) ? body?.sid : null);
  return typeof id === "string" && id ? type + ":" + id : null;
}

/** Queue and send one encrypted message to an already linked contact. */
export async function sendSupabaseMessage({ contact, type, body }) {
  if (!contact || typeof contact !== "object" ||
      typeof contact.user_id !== "string" || !SUPABASE_UUID_RE.test(contact.user_id) ||
      typeof contact.invitation_id !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(contact.invitation_id) ||
      (!contact.supabase_invitation_redeemed_at && !contact.supabase_contact_accepted_at)) {
    throw new TypeError("Контакт ещё не подтвердил связь через Supabase или не содержит общего ключа.");
  }
  const identity = await getSupabaseIdentity();
  const recipientId = contact.user_id.toLowerCase();
  if (identity.user_id === recipientId) throw new Error("Нельзя отправить сообщение самому себе.");
  // Sequence reservation and the recoverable outbox row share one IndexedDB transaction.
  const dedupeKey = supabaseOutboxDedupeKey(type, body);
  const queued = await enqueueSupabaseOutboxMessage(recipientId, type, body, dedupeKey);
  let flushed;
  try {
    flushed = await flushSupabaseOutbox({ contact, senderId: identity.user_id });
  } catch (error) {
    const failure = new Error(error?.message || String(error));
    failure.name = error?.name || "Error";
    failure.retryable = error?.retryable === true ||
      ["NetworkError", "AbortError", "TimeoutError"].includes(failure.name) ||
      (failure.name === "TypeError" && /fetch|network|load failed/i.test(failure.message)) ||
      [408, 429].includes(Number(error?.status)) || Number(error?.status) >= 500;
    failure.queuedSequence = String(queued.sequence);
    throw failure;
  }
  const encrypted = flushed.encrypted.find(item => item.sequence === String(queued.sequence)) || null;
  const keyCandidates = [
    ["pending_secret", contact.pending_secret],
    ["invitation_id", contact.invitation_id],
    ["previous_secret", contact.previous_secret],
    ...(Array.isArray(contact.historical_secrets) ? contact.historical_secrets.map((item, index) => ["historical_secret_" + index, item?.secret]) : [])
  ].filter(([, secret]) => typeof secret === "string" && !!secret);
  const keyInventory = [];
  for (const [slot, secret] of keyCandidates) {
    try {
      keyInventory.push({ slot, fingerprint: await fingerprintSupabaseSharedSecret({ sharedSecret: secret, senderId: identity.user_id, recipientId }) });
    } catch (error) {
      keyInventory.push({ slot, fingerprint_error: String(error?.name || "unknown") });
    }
  }
  return {
    sequence: queued.sequence,
    queued: false,
    keyFingerprint: encrypted?.keyFingerprint || null,
    keySlot: encrypted?.keySlot || "unknown_existing_envelope",
    keyInventory,
    outgoingDiagnostics: flushed.encrypted.map(item => ({ ...item, keyInventory })),
    envelopeVersion: encrypted ? 1 : null
  };
}

/** Flush pending messages in sequence order; uncertain sends retain identical ciphertext for retry. */
async function flushSupabaseOutboxUnlocked({ contact, senderId = null }) {
  if (!contact || typeof contact !== "object" ||
      typeof contact.user_id !== "string" || !SUPABASE_UUID_RE.test(contact.user_id) ||
      typeof contact.invitation_id !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(contact.invitation_id)) {
    throw new TypeError("A valid Supabase contact is required to flush its outbox.");
  }
  const identity = senderId ? { user_id: senderId } : await getSupabaseIdentity();
  const recipientId = contact.user_id.toLowerCase();
  const sender = identity.user_id.toLowerCase();
  if (!SUPABASE_UUID_RE.test(sender) || !SUPABASE_UUID_RE.test(recipientId) || sender === recipientId) {
    throw new TypeError("Invalid Supabase sender or recipient identity.");
  }
  const supabase = getSupabaseClient();
  const pending = await listSupabaseOutboxMessages(recipientId);
  let sent = 0;
  const encrypted = [];
  for (let message of pending) {
    if (!message.payload) {
      if (!message.body || typeof message.body !== "object") {
        throw new Error("В исходящей очереди Supabase повреждено неподготовленное сообщение.");
      }
      const keyFingerprint = await fingerprintSupabaseSharedSecret({
        sharedSecret: contact.invitation_id, senderId: sender, recipientId
      });
      const payload = await encryptSupabaseMessage({
        sharedSecret: contact.invitation_id,
        senderId: sender,
        recipientId,
        message: { type: message.type, seq: message.sequence, body: message.body }
      });
      encrypted.push({ sequence: String(message.sequence), keyFingerprint, keySlot: "invitation_id", reusedEnvelope: false });
      message = await saveSupabaseOutboxEnvelope(message.id, payload, { keyFingerprint, keySlot: "invitation_id" });
    } else {
      encrypted.push({
        sequence: String(message.sequence),
        keyFingerprint: typeof message.key_fingerprint === "string" ? message.key_fingerprint : null,
        keySlot: typeof message.key_slot === "string" ? message.key_slot : "unknown_existing_envelope",
        reusedEnvelope: true
      });
    }
    const { data, error } = await supabase.rpc("submit_message", {
      p_payload: message.payload,
      p_recipient_id: recipientId,
      p_invitation_id: null
    });
    if (error) {
      const failure = new Error("Сообщение Supabase seq=" + message.sequence + " осталось в исходящей очереди: " + error.message);
      const status = Number(error.status);
      failure.retryable = !Number.isFinite(status) || status === 408 || status === 429 || status >= 500;
      throw failure;
    }
    if (typeof data !== "string" || Number.isNaN(Date.parse(data))) {
      throw new Error("Supabase не вернул корректное время для сообщения seq=" + message.sequence + "; сообщение оставлено в очереди для безопасного повтора.");
    }
    await deleteSupabaseOutboxMessage(message.id);
    sent++;
  }
  return { sent, remaining: (await listSupabaseOutboxMessages(recipientId)).length, encrypted };
}


/** Serialize all outbox flushes for one recipient across tabs. */
export async function flushSupabaseOutbox(options) {
  const recipientId = options?.contact?.user_id;
  if (typeof recipientId !== "string" || !SUPABASE_UUID_RE.test(recipientId)) {
    throw new TypeError("A valid Supabase recipient is required to flush its outbox.");
  }
  const key = recipientId.toLowerCase();
  const run = () => flushSupabaseOutboxUnlocked(options);
  if (globalThis.navigator?.locks?.request) {
    return navigator.locks.request("voicelink-supabase-outbox:" + key, { mode: "exclusive" }, run);
  }
  const previous = outboxFlushFallbacks.get(key) || Promise.resolve();
  const current = previous.catch(() => {}).then(run);
  outboxFlushFallbacks.set(key, current);
  try {
    return await current;
  } finally {
    if (outboxFlushFallbacks.get(key) === current) outboxFlushFallbacks.delete(key);
  }
}
export async function submitSupabaseInvitationAcceptance({ contact, sender }) {
  if (!contact || typeof contact !== "object" ||
      typeof contact.user_id !== "string" || !SUPABASE_UUID_RE.test(contact.user_id) ||
      typeof contact.invitation_id !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(contact.invitation_id) ||
      !sender || typeof sender !== "object") {
    throw new TypeError("Контакт или данные отправителя приглашения неполны.");
  }
  const identity = await getSupabaseIdentity();
  const recipientId = contact.user_id.toLowerCase();
  if (identity.user_id === recipientId) throw new Error("Нельзя принять собственное Supabase-приглашение.");
  if (sender.user_id && sender.user_id.toLowerCase() !== identity.user_id) {
    throw new Error("Идентификатор отправителя не совпадает с Supabase Auth session.");
  }
  const body = {
    user_id: identity.user_id,
    invitation_id: contact.grant_id || contact.invitation_id,
    request_id: crypto.randomUUID(),
    ...(typeof sender.display_name === "string" && sender.display_name.trim()
      ? { display_name: sender.display_name.trim().slice(0, 40) } : {}),
    ...(typeof sender.push_subscription_id === "string" && sender.push_subscription_id.trim()
      ? { push_subscription_id: sender.push_subscription_id.trim() } : {})
  };
  const payload = await encryptSupabaseMessage({
    sharedSecret: contact.invitation_id,
    senderId: identity.user_id,
    recipientId,
    message: { type: "contact_accept", seq: "1", body }
  });
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.rpc("submit_message", {
    p_payload: payload,
    p_recipient_id: null,
    p_invitation_id: contact.invitation_id
  });
  if (error) throw new Error("Supabase не принял первое зашифрованное сообщение: " + error.message);
  if (typeof data !== "string" || Number.isNaN(Date.parse(data))) {
    throw new Error("Supabase не вернул корректное время создания первого сообщения.");
  }
  return { created_at: data, sender_id: identity.user_id, recipient_id: recipientId };
}


const SUPABASE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function subscribeSupabaseInbox(userId, onMessage, onStatus = () => {}, onDiagnostic = () => {}) {
  if (typeof userId !== "string" || !SUPABASE_UUID_RE.test(userId) || typeof onMessage !== "function") {
    throw new TypeError("A valid Supabase inbox identity and message handler are required.");
  }
  return getSupabaseClient()
    .channel("inbox:" + userId.toLowerCase(), { config: { private: true } })
    .on("broadcast", { event: "INSERT" }, message => {
      // Log the broadcast boundary before extracting or handing off the row.
      const record = message?.payload?.record || message?.record || null;
      const meta = {
        event: message?.event || message?.type || "INSERT",
        hasPayload: !!message?.payload,
        hasRecord: !!record,
        sender: typeof record?.sender_id === "string" ? record.sender_id.slice(0, 8) : null,
        recipientSeq: record?.recipient_seq == null ? null : String(record.recipient_seq),
        createdAt: record?.created_at || null
      };
      try { onDiagnostic("broadcast_callback_received", meta); }
      catch (error) { console.error("VoiceLink Realtime diagnostic callback failed:", error); }
      if (!record) {
        try { onDiagnostic("broadcast_without_record", meta); } catch {}
        return;
      }
      try { onDiagnostic("record_extracted", meta); }
      catch (error) { console.error("VoiceLink Realtime diagnostic callback failed:", error); }
      Promise.resolve()
        .then(() => onMessage(record))
        .then(() => {
          try { onDiagnostic("application_handler_resolved", meta); }
          catch (error) { console.error("VoiceLink Realtime diagnostic callback failed:", error); }
        })
        .catch(error => {
          const failure = { ...meta, error: error?.message || String(error) };
          try { onDiagnostic("application_handler_rejected", failure); } catch {}
          console.error("VoiceLink Supabase inbox handler failed:", error);
        });
    })
    .subscribe(status => onStatus(status));
}

export async function fetchSupabaseInbox(userId, afterRecipientSeq = "0", pageSize = 500) {
  if (typeof userId !== "string" || !SUPABASE_UUID_RE.test(userId)) {
    throw new TypeError("A valid Supabase inbox identity is required.");
  }
  const cursor = String(afterRecipientSeq);
  if (!/^(0|[1-9][0-9]*)$/.test(cursor)) {
    throw new TypeError("A valid recipient_seq cursor is required.");
  }
  const safePageSize = Math.max(1, Math.min(1000, Math.trunc(Number(pageSize) || 500)));
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.from("messages")
    .select("recipient_seq,sender_id,recipient_id,payload,created_at")
    .eq("recipient_id", userId.toLowerCase())
    .gt("recipient_seq", cursor)
    .order("recipient_seq", { ascending: true })
    .limit(safePageSize);
  if (error) throw new Error("Не удалось восстановить входящие сообщения Supabase: " + error.message);
  return Array.isArray(data) ? data : [];
}

export async function decryptSupabaseInboxRecord(record, sharedSecret) {
  if (!record || typeof record !== "object" || typeof record.sender_id !== "string" ||
      typeof record.recipient_id !== "string" || typeof record.created_at !== "string" || Number.isNaN(Date.parse(record.created_at)) || !record.payload) {
    throw new TypeError("Supabase inbox row is incomplete.");
  }
  const candidates = (Array.isArray(sharedSecret) ? sharedSecret : [sharedSecret])
    .filter((secret, index, values) => typeof secret === "string" && secret && values.indexOf(secret) === index);
  let lastError;
  for (const secret of candidates) {
    try {
      return await decryptSupabaseMessage({
        sharedSecret: secret, senderId: record.sender_id, recipientId: record.recipient_id, envelope: record.payload
      });
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("No active shared key can decrypt this Supabase inbox message.");
}
