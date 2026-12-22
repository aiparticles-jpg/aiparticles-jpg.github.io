const encoder = new TextEncoder();
const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;

function validSecret(value) {
  if (typeof value !== "string" || !SECRET_RE.test(value)) return false;
  try {
    const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - value.length % 4) % 4));
    return binary.length === 32;
  } catch { return false; }
}

/** Full SHA-256 fingerprint; context is a public purpose/direction label, never secret material. */
export async function fingerprintKeyMaterial(secret, context = "shared-secret") {
  if (!validSecret(secret)) throw new TypeError("Key material is not a valid 256-bit Base64URL secret.");
  if (typeof context !== "string" || !context || context.length > 160) throw new TypeError("Invalid key fingerprint context.");
  const digest = new Uint8Array(await crypto.subtle.digest(
    "SHA-256", encoder.encode("voicelink-key-fingerprint-v1|" + context + "|" + secret)
  ));
  return [...digest].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

/** Fingerprint the actual HKDF-derived AES-GCM key bytes used by Pairwise envelope v2. */
export async function fingerprintPairwiseDerivedKey(secret, direction) {
  if (!validSecret(secret)) throw new TypeError("Key material is not a valid 256-bit Base64URL secret.");
  if (direction !== "a-to-b" && direction !== "b-to-a") throw new TypeError("Invalid Pairwise key direction.");
  const binary = atob(secret.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - secret.length % 4) % 4));
  const raw = Uint8Array.from(binary, character => character.charCodeAt(0));
  const material = await crypto.subtle.importKey("raw", raw, "HKDF", false, ["deriveBits"]);
  const salt = await crypto.subtle.digest("SHA-256", encoder.encode("voicelink-pairwise-envelope-v2"));
  const bits = await crypto.subtle.deriveBits({
    name: "HKDF", hash: "SHA-256", salt,
    info: encoder.encode("voicelink-pairwise-envelope-v2|" + direction)
  }, material, 256);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bits));
  return [...digest].map(byte => byte.toString(16).padStart(2, "0")).join("");
}
