/**
 * Commit a durable conversation effect before notifying page-local UI.
 * Persistence failures propagate; presentation failures never roll back durable state.
 */
export async function persistThenNotify(persist, notify, event, onNotifyError = () => {}) {
  if (typeof persist !== "function" || typeof notify !== "function") {
    throw new TypeError("Persistence and notification callbacks are required.");
  }
  const result = await persist(event);
  try {
    await notify(event);
  } catch (error) {
    try { onNotifyError(error); } catch {}
  }
  return result;
}
