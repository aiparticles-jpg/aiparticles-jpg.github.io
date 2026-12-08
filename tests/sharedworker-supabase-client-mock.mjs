export function createClient(_url, _key, options = {}) {
  const getAccessToken = options?.realtime?.accessToken;
  let currentToken = null;
  const realtime = {
    async setAuth(token = null) {
      const nextToken = token || (typeof getAccessToken === "function" ? await getAccessToken() : null);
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
        subscribe() { return this; }
      };
    },
    rpc: async () => ({ data: null, error: null })
  };
}
