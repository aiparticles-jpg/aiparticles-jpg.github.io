export function createClient(_url, _key, options = {}) {
  const getAccessToken = options?.realtime?.accessToken;
  const control = new BroadcastChannel("voicelink-ci-realtime-control");
  let currentToken = null;
  let statusCallback = null;
  const resolveToken = async () => typeof getAccessToken === "function" ? await getAccessToken() : null;
  control.addEventListener("message", async event => {
    const data = event.data || {};
    if (data.type !== "RECONNECT") return;
    try {
      statusCallback?.("CHANNEL_ERROR");
      currentToken = await resolveToken();
      statusCallback?.("SUBSCRIBED");
      control.postMessage({
        type: "RECONNECT_RESULT",
        ok: typeof currentToken === "string" && currentToken.length >= 20,
        tokenMatchesExpected: currentToken === data.expectedToken
      });
    } catch (error) {
      control.postMessage({ type: "RECONNECT_RESULT", ok: false, error: String(error?.message || error) });
    }
  });
  const realtime = {
    async setAuth(token = null) {
      const nextToken = token || await resolveToken();
      if (typeof nextToken !== "string" || nextToken.length < 20) {
        throw new Error("Realtime mock did not receive a current access token.");
      }
      currentToken = nextToken;
    },
    get currentToken() { return currentToken; }
  };
  return {
    realtime,
    channel() {
      return {
        on() { return this; },
        subscribe(callback) {
          statusCallback = callback;
          setTimeout(() => callback("SUBSCRIBED"), 25);
          return this;
        }
      };
    },
    rpc: async () => ({ data: null, error: null })
  };
}
