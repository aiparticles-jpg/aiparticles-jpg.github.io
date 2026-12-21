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

function addCandidate(entries, { source, slot, secret, contactRef = null, context = "shared-secret" }) {
  if (secret === undefined || secret === null || secret === "") {
    entries.push({ source, slot, contact_ref: contactRef, status: "missing" });
    return;
  }
  if (!validSecret(secret)) {
    entries.push({ source, slot, contact_ref: contactRef, status: "invalid_format" });
    return;
  }
  entries.push({ source, slot, contact_ref: contactRef, status: "present", secret, context });
}

/** Build an inventory from the existing stores without returning secret bytes to the caller. */
export async function collectKeyInventory({ pairwiseContacts = [], legacyContacts = [], issuedInvitations = [], legacyLocalStorageEntries = [] } = {}) {
  const candidates = [];
  for (const contact of pairwiseContacts) {
    const ref = typeof contact?.contact_surrogate === "string" ? contact.contact_surrogate : "unknown";
    addCandidate(candidates, { source: "pairwise_contacts", slot: "shared_secret", secret: contact?.shared_secret, contactRef: ref });
  }
  for (const contact of legacyContacts) {
    const ref = typeof contact?.user_id === "string" ? "legacy:" + contact.user_id.slice(0, 8) : "legacy:unknown";
    const slots = [
      ["shared_secret", contact?.shared_secret],
      ["secret", contact?.secret],
      ["invitation_id", contact?.invitation_id],
      ["pending_secret", contact?.pending_secret],
      ["previous_secret", contact?.previous_secret]
    ];
    for (const [slot, secret] of slots) if (secret !== undefined && secret !== null) {
      addCandidate(candidates, { source: "legacy_contacts", slot, secret, contactRef: ref });
    }
    if (Array.isArray(contact?.historical_secrets)) {
      contact.historical_secrets.forEach((item, index) => addCandidate(candidates, {
        source: "legacy_contacts", slot: "historical_secret_" + index, secret: item?.secret, contactRef: ref
      }));
    }
  }
  for (const invitation of issuedInvitations) {
    if (invitation?.kind === "pairwise") {
      addCandidate(candidates, { source: "issued_invitations", slot: "pairwise_invitation_id",
        secret: invitation.invitation_id, contactRef: "issued:" + String(invitation.id || "").slice(0, 24) });
    } else if (invitation?.secret !== undefined && invitation?.secret !== null) {
      addCandidate(candidates, { source: "issued_invitations", slot: "legacy_invitation_secret",
        secret: invitation.secret, contactRef: "issued:" + String(invitation.id || "").slice(0, 24) });
    }
  }
  for (let index = 0; index < legacyLocalStorageEntries.length; index++) {
    const entry = legacyLocalStorageEntries[index];
    let parsed = entry?.value;
    try { parsed = JSON.parse(entry?.value); } catch {}
    const found = [];
    const visit = (value, path = "value", seen = new WeakSet()) => {
      if (typeof value === "string") {
        if (validSecret(value)) found.push({ path, secret: value });
        return;
      }
      if (!value || typeof value !== "object" || seen.has(value)) return;
      seen.add(value);
      if (Array.isArray(value)) value.forEach((item, child) => visit(item, path + "[" + child + "]", seen));
      else for (const [key, child] of Object.entries(value)) visit(child, path + "." + key, seen);
      seen.delete(value);
    };
    visit(parsed);
    if (!found.length) candidates.push({ source: "legacy_local_storage", slot: "entry_" + index,
      contact_ref: "legacy_local_storage", status: "no_key_material" });
    for (const item of found) addCandidate(candidates, {
      source: "legacy_local_storage", slot: "entry_" + index + item.path,
      secret: item.secret, contactRef: "legacy_local_storage"
    });
  }
  const result = [];
  for (const item of candidates) {
    if (item.status !== "present") { result.push(item); continue; }
    try {
      const fingerprint = await fingerprintKeyMaterial(item.secret, item.context);
      result.push({ source: item.source, slot: item.slot, contact_ref: item.contact_ref,
        status: "present", fingerprint });
    } catch (error) {
      result.push({ source: item.source, slot: item.slot, contact_ref: item.contact_ref,
        status: "fingerprint_error", error_name: String(error?.name || "Error").slice(0, 40) });
    }
  }
  return result;
}
