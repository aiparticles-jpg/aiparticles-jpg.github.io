const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function loginOneSignalIdentity(oneSignal, userId) {
  if (typeof userId !== "string" || !UUID_RE.test(userId)) {
    throw new TypeError("A valid Supabase Auth UUID is required for OneSignal.login.");
  }
  if (!oneSignal || typeof oneSignal.login !== "function") {
    throw new TypeError("OneSignal SDK v16 login() is unavailable.");
  }
  const externalId = userId.toLowerCase();
  await oneSignal.login(externalId);
  return externalId;
}
