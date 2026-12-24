function parseRetryAfterMs(value, now = Date.now()) {
  if (typeof value !== "string" || !value.trim()) return 0;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : 0;
}

function createOneSignalUserLookup({
  fetchImpl = globalThis.fetch,
  minIntervalMs = 1100,
  maxRateLimitRetries = 2,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  now = () => Date.now(),
  onAttempt = () => {}
} = {}) {
  let queue = Promise.resolve();
  let nextAllowedAt = 0;

  function lookup({ appId, externalId, apiKey }) {
    const operation = queue.then(async () => {
      for (let attempt = 0; ; attempt += 1) {
        const waitMs = Math.max(0, nextAllowedAt - now());
        if (waitMs) await sleep(waitMs);
        const startedAt = now();
        nextAllowedAt = startedAt + minIntervalMs;
        const response = await fetchImpl(
          "https://api.onesignal.com/apps/" + appId + "/users/by/external_id/" + encodeURIComponent(externalId),
          { headers: { Authorization: "Key " + apiKey, Accept: "application/json" } }
        );
        const retryAfterMs = response.status === 429
          ? Math.max(minIntervalMs, parseRetryAfterMs(response.headers?.get?.("Retry-After"), now()))
          : 0;
        onAttempt({
          status: response.status,
          attempt: attempt + 1,
          elapsedMs: Math.max(0, now() - startedAt),
          retryAfterMs
        });
        if (response.status !== 429 || attempt >= maxRateLimitRetries) return response;
        await sleep(retryAfterMs);
        nextAllowedAt = Math.max(nextAllowedAt, now() + minIntervalMs);
      }
    });
    queue = operation.then(() => undefined, () => undefined);
    return operation;
  }

  return { lookup };
}
\nmodule.exports = { createOneSignalUserLookup };\n