/**
 * SharedWorker Inbox recovery retry and pass lifecycle.
 * Timers and queue execution are injected so retry behavior can be tested
 * without a browser or a live SharedWorker.
 */
export function createInboxRecoveryRetryScheduler({
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  enqueue,
  recover,
  onError = () => {},
  delayMs = 5000
}) {
  let timer = null;
  return {
    schedule() {
      if (timer !== null) return false;
      timer = setTimer(() => {
        timer = null;
        Promise.resolve(enqueue(() => recover())).catch(onError);
      }, delayMs);
      return true;
    },
    cancel() {
      if (timer === null) return false;
      clearTimer(timer);
      timer = null;
      return true;
    },
    get scheduled() { return timer !== null; }
  };
}

export async function runInboxRecoveryPass({ run, scheduleRetry, onFinally }) {
  try {
    return await run();
  } catch (error) {
    scheduleRetry();
    throw error;
  } finally {
    await onFinally?.();
  }
}
