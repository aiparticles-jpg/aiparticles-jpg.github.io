export function createClient() {
  const realtime = { setAuth: async () => {} };
  return {
    realtime,
    channel() {
      return {
        on() { return this; },
        subscribe(callback) { setTimeout(() => callback("SUBSCRIBED"), 25); return this; }
      };
    },
    rpc: async () => ({ data: null, error: null })
  };
}
