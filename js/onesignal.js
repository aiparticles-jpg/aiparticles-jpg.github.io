import { loginOneSignalIdentity } from "./onesignal-identity.mjs?v=1";

const APP_ID = "6eba7e51-55f4-4230-b78b-70c6dd293054";
const SDK_URL = "https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.page.js";
let initialization;
let sdkLoadPromise;

function reportStatus(status, text) {
  window.dispatchEvent(new CustomEvent("voicelink:onesignal-status", {
    detail: { status, text }
  }));
}

function loadOneSignalSdk() {
  if (window.OneSignal) return Promise.resolve();
  if (sdkLoadPromise) return sdkLoadPromise;

  sdkLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SDK_URL;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Не удалось загрузить OneSignal SDK с cdn.onesignal.com."));
    document.head.appendChild(script);
  });
  return sdkLoadPromise;
}

function traceOneSignalInit(stage, detail = {}) {
  const entry = { stage, at: Date.now(), ...detail };
  try {
    const trace = window.__vlOneSignalInitTrace || (window.__vlOneSignalInitTrace = []);
    trace.push(entry);
    if (trace.length > 40) trace.shift();
  } catch {}
  try {
    window.dispatchEvent(new CustomEvent("voicelink:onesignal-trace", { detail: entry }));
  } catch {}
}

export function initializeOneSignal() {
  if (initialization) return initialization;
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
    reportStatus("error", "Недоступен: браузер не поддерживает Web Push");
    return Promise.reject(new Error("Этот браузер не поддерживает Web Push."));
  }

  reportStatus("loading", "Загружается…");
  const task = new Promise((resolve, reject) => {
    let settled = false;
    let initStarted = false;
    const timeoutMs = Number.isFinite(window.__vlOneSignalInitTimeoutMs)
      ? Math.max(20000, Math.min(60000, window.__vlOneSignalInitTimeoutMs))
      : 20000;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      traceOneSignalInit("init_timeout", {
        hasGlobal: !!window.OneSignal,
        hasInit: typeof window.OneSignal?.init === "function",
        deferredType: typeof window.OneSignalDeferred,
        deferredLength: Array.isArray(window.OneSignalDeferred) ? window.OneSignalDeferred.length : null
      });
      reportStatus("error", "Недоступен: превышено время ожидания SDK");
      reject(new Error("OneSignal SDK не загрузился за 20 секунд. Проверьте соединение и настройки Web Push."));
    }, timeoutMs);

    const initialize = async OneSignal => {
      if (settled || initStarted) return;
      if (!OneSignal || typeof OneSignal.init !== "function") {
        traceOneSignalInit("deferred_without_init", { hasGlobal: !!window.OneSignal });
        return;
      }
      initStarted = true;
      traceOneSignalInit("init_started");
      try {
        await OneSignal.init({
          appId: APP_ID,
          autoRegister: false,
          serviceWorkerPath: "/OneSignalSDKWorker.js",
          serviceWorkerParam: { scope: "/" }
        });
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        traceOneSignalInit("init_ready");
        reportStatus("ready", "Инициализирован");
        resolve(OneSignal);
      } catch (error) {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        traceOneSignalInit("init_error", { message: String(error?.message || error) });
        reportStatus("error", "Недоступен: ошибка инициализации");
        reject(error);
      }
    };

    window.OneSignalDeferred = window.OneSignalDeferred || [];
    window.OneSignalDeferred.push(initialize);

    loadOneSignalSdk().then(() => {
      traceOneSignalInit("script_loaded", {
        hasGlobal: !!window.OneSignal,
        hasInit: typeof window.OneSignal?.init === "function",
        deferredType: typeof window.OneSignalDeferred,
        deferredLength: Array.isArray(window.OneSignalDeferred) ? window.OneSignalDeferred.length : null
      });
      // If the SDK was already present or did not drain the deferred queue,
      // initialize directly. The guard prevents duplicate OneSignal.init calls.
      if (!initStarted && window.OneSignal) void initialize(window.OneSignal);
    }).catch(error => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      traceOneSignalInit("script_error", { message: String(error?.message || error) });
      reportStatus("error", "Недоступен: не удалось загрузить SDK");
      reject(error);
    });
  });

  initialization = task.catch(error => {
    initialization = null;
    throw error;
  });
  return initialization;
}

// Push permission is managed by the SDK, but Subscription IDs are never read in browser code.
export async function enableOneSignalPush() {
  const OneSignal = await initializeOneSignal();
  if (!("Notification" in window)) throw new Error("Этот браузер не поддерживает разрешения на уведомления.");
  let permission = Notification.permission;
  if (permission === "denied") {
    throw new Error("Уведомления для VoiceLink запрещены в настройках браузера. Разрешите уведомления для этого сайта и повторите попытку.");
  }
  if (permission === "default") {
    await OneSignal.Notifications.requestPermission();
    permission = Notification.permission;
  }
  if (permission !== "granted") throw new Error("Разрешение на уведомления не получено.");
  await OneSignal.User.PushSubscription.optIn();
  traceOneSignalInit("push_opt_in_requested", { permission });
  return true;
}

export async function getOneSignalPushDiagnostics() {
  const permission = "Notification" in window ? Notification.permission : "unsupported";
  const result = {
    permission,
    supported: "serviceWorker" in navigator && "PushManager" in window,
    optedIn: null
  };
  try {
    const OneSignal = await initializeOneSignal();
    const subscription = OneSignal.User?.PushSubscription;
    if (typeof subscription?.optedIn === "boolean") result.optedIn = subscription.optedIn;
  } catch (error) {
    result.error = error?.message || String(error);
  }
  return result;
}


export async function loginOneSignalUser(userId) {
  const OneSignal = await initializeOneSignal();
  return loginOneSignalIdentity(OneSignal, userId);
}
