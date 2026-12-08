export function createClient() {
  const realtime = { setAuth: async () => {} };
  return {
    realtime,
    channel() {
      return {
        on() { return this; },
        subscribe(callback) { queueMicrotask(() => callback("SUBSCRIBED")); return this; }
      };
    },
    rpc: async () => ({ data: null, error: null })
  };
}
