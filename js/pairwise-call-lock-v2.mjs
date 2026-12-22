const SURROGATE_RE = /^[0-9a-f]{16}$/;

 /**
  * Best-effort exclusive per-contact call ownership across same-origin tabs.
  * The caller must release the lease on call end and when its document becomes
  * hidden; hidden tabs are never allowed to acquire a new lease.
  */
export async function acquirePairwiseCallTabLock(contactSurrogate, {
  locks = globalThis.navigator?.locks,
  isVisible = () => globalThis.document?.visibilityState === "visible"
} = {}) {
  if (typeof contactSurrogate !== "string" || !SURROGATE_RE.test(contactSurrogate)) {
    throw new TypeError("Invalid pairwise contact surrogate for call lock.");
  }
  if (!locks || typeof locks.request !== "function") {
    throw new Error("Web Locks API is required for pairwise call ownership.");
  }
  if (!isVisible()) return null;

  let settleLease;
  let releaseHold;
  const leaseReady = new Promise(resolve => { settleLease = resolve; });
  const hold = new Promise(resolve => { releaseHold = resolve; });
  const lockName = "voicelink-pairwise-call:" + contactSurrogate;
  const request = locks.request(lockName, { mode: "exclusive", ifAvailable: true }, async lock => {
    if (!lock || !isVisible()) {
      settleLease(null);
      return;
    }
    let released = false;
    settleLease(Object.freeze({
      name: lockName,
      release() {
        if (released) return;
        released = true;
        releaseHold();
      }
    }));
    await hold;
  });
  request.catch(error => settleLease(Promise.reject(error)));
  const lease = await leaseReady;
  if (!lease) await request;
  return lease;
}
