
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
