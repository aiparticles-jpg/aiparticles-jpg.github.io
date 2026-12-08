const WORKER_URL = new URL("./conversation-repository.sharedworker.js?v=1", import.meta.url);
const WORKER_NAME = "voicelink-conversation-repository-v1";
const REQUEST_TIMEOUT_MS = 30000;

export function createConversationRepositoryClient() {
  if (typeof SharedWorker !== "function") {
    throw new Error("SharedWorker is unavailable in this browser.");
  }

  const worker = new SharedWorker(WORKER_URL, {
    type: "module",
    name: WORKER_NAME
  });
  const port = worker.port;
  const pending = new Map();

  port.onmessage = event => {
    const message = event.data || {};
    if (message.type !== "CONVERSATION_REPOSITORY_RESULT" || typeof message.id !== "string") return;
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    clearTimeout(request.timeout);
    if (message.ok) request.resolve(message.result);
    else request.reject(new Error(message.error || "Conversation repository request failed."));
  };

  port.onmessageerror = () => {
    for (const request of pending.values()) {
      clearTimeout(request.timeout);
      request.reject(new Error("SharedWorker returned an unreadable conversation repository response."));
    }
    pending.clear();
  };
  port.start();

  function call(method, args) {
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(new Error("SharedWorker conversation repository timed out: " + method));
      }, REQUEST_TIMEOUT_MS);
      pending.set(id, { resolve, reject, timeout });
      try {
        port.postMessage({ id, method, args });
      } catch (error) {
        clearTimeout(timeout);
        pending.delete(id);
        reject(error);
      }
    });
  }

  return Object.freeze({
    persistEvent: event => call("persistEvent", { event }),
    markSent: event => call("markSent", { event }),
    markDelivered: event => call("markDelivered", { event }),
    listEvents: contactUserId => call("listEvents", { contactUserId })
  });
}
