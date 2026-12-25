
const SUPABASE_URL = "https://lcmccpecmtnqknthtijl.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_GEu1s4k6b44_2km0_9w1gw_3RuiN_S9";
const STORAGE_KEY = "voicelink-supabase-auth-v1";

let client;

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

const DIAGNOSTIC_CHUNK_MAX_BYTES = 60 * 1024;

function diagnosticTextBytes(value) {
  return new TextEncoder().encode(value).length;
}

function splitDiagnosticLine(line, maxBytes) {
  const parts = [];
  let part = "";
  let partBytes = 0;
  for (const character of line) {
    const characterBytes = diagnosticTextBytes(character);
    if (part && partBytes + characterBytes > maxBytes) {
      parts.push(part);
      part = "";
      partBytes = 0;
    }
    part += character;
    partBytes += characterBytes;
  }
  if (part || !parts.length) parts.push(part);
  return parts;
}

export function buildDiagnosticChunks(appEntries, serviceWorkerEntries) {
  const chunks = [];
  let current = { app: [], serviceWorker: [], bytes: 0 };
  const startChunk = () => {
    if (current.app.length || current.serviceWorker.length || !chunks.length) chunks.push(current);
    current = { app: [], serviceWorker: [], bytes: 0 };
  };
  const addEntries = (entries, field) => {
    for (const original of entries) {
      const safeLine = String(original);
      const fragments = splitDiagnosticLine(safeLine, DIAGNOSTIC_CHUNK_MAX_BYTES - 256);
      for (const line of fragments) {
        const lineBytes = diagnosticTextBytes(line) + 1;
        if (current.bytes + lineBytes > DIAGNOSTIC_CHUNK_MAX_BYTES - 256) startChunk();
        current[field].push(line);
        current.bytes += lineBytes;
      }
    }
  };
  addEntries(appEntries, "app");
  addEntries(serviceWorkerEntries, "serviceWorker");
  if (current.app.length || current.serviceWorker.length || !chunks.length) chunks.push(current);
  const total = chunks.length;
  return chunks.map((chunk, index) => {
    const header = `=== Диагностика: чанк ${index + 1} из ${total} ===`;
    const appLog = [header, ...chunk.app].join("\n");
    const serviceWorkerLog = chunk.serviceWorker.join("\n");
    const totalBytes = diagnosticTextBytes(appLog) + diagnosticTextBytes(serviceWorkerLog);
    if (totalBytes > DIAGNOSTIC_CHUNK_MAX_BYTES) {
      throw new RangeError(`Диагностический чанк ${index + 1} превышает 60 КиБ.`);
    }
    return { app_log: appLog, service_worker_log: serviceWorkerLog, chunk_index: index + 1, chunk_count: total };
  });
}

/** Upload the accumulated diagnostic event queues as ordered, size-bounded chunks. */
export async function submitSupabaseDiagnosticSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw new TypeError("Диагностический снимок должен быть объектом.");
  }
  const appEntries = Array.isArray(snapshot.app_log_entries)
    ? snapshot.app_log_entries.map(String)
    : (typeof snapshot.app_log === "string" && snapshot.app_log ? snapshot.app_log.split("\n") : []);
  const serviceWorkerEntries = Array.isArray(snapshot.service_worker_log_entries)
    ? snapshot.service_worker_log_entries.map(String)
    : (typeof snapshot.service_worker_log === "string" && snapshot.service_worker_log ? snapshot.service_worker_log.split("\n") : []);
  const chunks = buildDiagnosticChunks(appEntries, serviceWorkerEntries);
  const identity = await getSupabaseIdentity();
  const supabase = getSupabaseClient();
  const ids = [];
  let createdAt = null;
  for (const chunk of chunks) {
    const row = {
      user_id: identity.user_id,
      captured_at: typeof snapshot.captured_at === "string" ? snapshot.captured_at : new Date().toISOString(),
      app_version: typeof snapshot.app_version === "string" ? snapshot.app_version.slice(0, 80) : null,
      metadata: {
        ...(snapshot.metadata && typeof snapshot.metadata === "object" && !Array.isArray(snapshot.metadata)
          ? snapshot.metadata : {}),
        diagnostic_chunk: { index: chunk.chunk_index, count: chunk.chunk_count }
      },
      app_log: chunk.app_log,
      service_worker_log: chunk.service_worker_log
    };
    if (diagnosticTextBytes(row.app_log) > 65536 || diagnosticTextBytes(row.service_worker_log) > 65536) {
      throw new RangeError(`Диагностический чанк ${chunk.chunk_index} превышает лимит поля Supabase.`);
    }
    const { data, error } = await supabase.from("diagnostic_sessions")
      .insert(row)
      .select("id,created_at")
      .single();
    if (error) throw new Error(`Supabase не сохранил диагностический чанк ${chunk.chunk_index} из ${chunk.chunk_count}: ${error.message}`);
    if (!data || data.id == null) throw new Error(`Supabase не вернул идентификатор диагностического чанка ${chunk.chunk_index}.`);
    ids.push(String(data.id));
    if (!createdAt) createdAt = data.created_at || null;
  }
  return { id: ids[0], ids, created_at: createdAt, chunk_count: chunks.length };
}
/**
 * Creates a server-side one-time invitation route. The raw 256-bit ID is
 * returned to the caller for inclusion in the invitation package; PostgreSQL
 * stores only its SHA-256 digest. The recipient redeems it through
 * submitSupabaseInvitationAcceptance(), which creates the contact link and
 * enqueues the first encrypted Supabase inbox message.
 */
