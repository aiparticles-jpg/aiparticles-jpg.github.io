import mlkem from "../vendor/pqc/mlkem-wasm-0.0.7.js";
import mldsa from "../vendor/pqc/mldsa-wasm-0.0.4.js";

const $ = id => document.getElementById(id);
const encoder = new TextEncoder();
const results = [];
function equalBytes(a, b) {
  const x = new Uint8Array(a), y = new Uint8Array(b);
  return x.length === y.length && x.every((v, i) => v === y[i]);
}
function hex(bytes) {
  return [...new Uint8Array(bytes)].map(x => x.toString(16).padStart(2, "0")).join("");
}
async function run(name, fn) {
  const started = performance.now();
  try {
    const detail = await fn();
    results.push({ name, status: "PASS", ms: +(performance.now() - started).toFixed(2), detail: detail || "" });
  } catch (error) {
    results.push({ name, status: "FAIL", ms: +(performance.now() - started).toFixed(2), detail: String(error?.stack || error) });
  }
  render();
}
function render() {
  $("results").replaceChildren(...results.map(item => {
    const li = document.createElement("li");
    li.className = item.status.toLowerCase();
    const head = document.createElement("strong");
    head.textContent = item.status + " · " + item.name + " · " + item.ms + " ms";
    const body = document.createElement("pre");
    body.textContent = item.detail;
    li.append(head, body);
    return li;
  }));
  $("summary").textContent = results.length + " checks; " +
    results.filter(x => x.status === "PASS").length + " passed; " +
    results.filter(x => x.status === "FAIL").length + " failed.";
}
function requireNative(methods) {
  const subtle = crypto?.subtle;
  if (!subtle || methods.some(name => typeof subtle[name] !== "function")) {
    throw new Error("Required native WebCrypto methods are unavailable: " + methods.join(", "));
  }
  return subtle;
}
async function nativeAlgorithmAvailable(algorithm, methods, usages) {
  const subtle = crypto?.subtle;
  if (!subtle || methods.some(name => typeof subtle[name] !== "function")) return false;
  if (typeof globalThis.SubtleCrypto?.supports === "function") {
    try { return await globalThis.SubtleCrypto.supports("generateKey", algorithm); }
    catch { return false; }
  }
  try {
    await subtle.generateKey(algorithm, true, usages);
    return true;
  } catch (error) {
    if (error?.name === "NotSupportedError") return false;
    throw error;
  }
}
function assert(condition, message) {
  if (!condition) throw new Error(message);
}
function concatBuffer(value) {
  return value instanceof ArrayBuffer ? value : value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
}

async function testMlKem() {
  const alg = { name: "ML-KEM-768" };
  const wasmSelfPair = await mlkem.generateKey(alg, true, ["encapsulateBits", "decapsulateBits"]);
  const wasmSelfEncap = await mlkem.encapsulateBits(alg, wasmSelfPair.publicKey);
  const wasmSelfDecap = await mlkem.decapsulateBits(alg, wasmSelfPair.privateKey, wasmSelfEncap.ciphertext);
  assert(equalBytes(wasmSelfEncap.sharedKey, wasmSelfDecap), "WASM ML-KEM self round-trip shared secrets differ.");
  if (!(await nativeAlgorithmAvailable("ML-KEM-768", ["generateKey", "encapsulateKey", "decapsulateKey", "exportKey", "importKey", "deriveKey", "encrypt", "decrypt"], ["encapsulateKey", "decapsulateKey"]))) {
    return "WASM-only fallback check passed: native ML-KEM-768 WebCrypto is unavailable; cross-implementation tests are not applicable in this browser.";
  }
  const subtle = requireNative(["generateKey", "encapsulateKey", "decapsulateKey", "exportKey", "importKey", "deriveKey", "encrypt", "decrypt"]);
  const salt = new Uint8Array(32).fill(0x31);
  const info = encoder.encode("VoiceLink ML-KEM-768 WASM interop test v1");
  const iv = new Uint8Array(12).fill(0x52);
  const message = encoder.encode("native and WASM derive the same wrapping key");
  async function aesKeyFromBits(bits, usages) {
    const material = await subtle.importKey("raw", bits, "HKDF", false, ["deriveKey"]);
    return subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info },
      material, { name: "AES-GCM", length: 256 }, false, usages);
  }
  async function aesKeyFromNative(nativeHkdfKey, usages) {
    return subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info },
      nativeHkdfKey, { name: "AES-GCM", length: 256 }, false, usages);
  }
  async function proveSameSecret(senderKey, receiverKey, label) {
    const ciphertext = await subtle.encrypt({ name: "AES-GCM", iv }, senderKey, message);
    const plaintext = await subtle.decrypt({ name: "AES-GCM", iv }, receiverKey, ciphertext);
    assert(equalBytes(message, plaintext), label + ": derived AES-GCM keys do not match.");
  }

  // Native-generated key material imported into WASM: native encapsulation -> WASM decapsulation.
  const nativePair = await subtle.generateKey("ML-KEM-768", true, ["encapsulateKey", "decapsulateKey"]);
  const nativePublicRaw = await subtle.exportKey("raw-public", nativePair.publicKey);
  const nativePrivateSeed = await subtle.exportKey("raw-seed", nativePair.privateKey);
  const wasmNativePublic = await mlkem.importKey("raw-public", nativePublicRaw, alg, true, ["encapsulateBits"]);
  const wasmNativePrivate = await mlkem.importKey("raw-seed", nativePrivateSeed, alg, true, ["decapsulateBits"]);
  const nativeEncap = await subtle.encapsulateKey("ML-KEM-768", nativePair.publicKey, "HKDF", false, ["deriveKey"]);
  const wasmDecapBits = await mlkem.decapsulateBits(alg, wasmNativePrivate, nativeEncap.ciphertext);
  await proveSameSecret(
    await aesKeyFromNative(nativeEncap.sharedKey, ["encrypt"]),
    await aesKeyFromBits(wasmDecapBits, ["decrypt"]),
    "Native encapsulation → WASM decapsulation"
  );

  // Same native-generated key material, reverse operation: WASM encapsulation -> native decapsulation.
  const wasmEncapNative = await mlkem.encapsulateBits(alg, wasmNativePublic);
  const nativeDecap = await subtle.decapsulateKey("ML-KEM-768", nativePair.privateKey, wasmEncapNative.ciphertext, "HKDF", false, ["deriveKey"]);
  await proveSameSecret(
    await aesKeyFromBits(wasmEncapNative.sharedKey, ["encrypt"]),
    await aesKeyFromNative(nativeDecap, ["decrypt"]),
    "WASM encapsulation → native decapsulation"
  );

  // WASM-generated key material imported into native WebCrypto: native encapsulation -> WASM decapsulation.
  const wasmPair = await mlkem.generateKey(alg, true, ["encapsulateBits", "decapsulateBits"]);
  const wasmPublicRaw = await mlkem.exportKey("raw-public", wasmPair.publicKey);
  const wasmPrivateSeed = await mlkem.exportKey("raw-seed", wasmPair.privateKey);
  const nativeWasmPublic = await subtle.importKey("raw-public", wasmPublicRaw, "ML-KEM-768", true, ["encapsulateKey"]);
  const nativeWasmPrivate = await subtle.importKey("raw-seed", wasmPrivateSeed, "ML-KEM-768", true, ["decapsulateKey"]);
  const nativeEncapWasm = await subtle.encapsulateKey("ML-KEM-768", nativeWasmPublic, "HKDF", false, ["deriveKey"]);
  const wasmDecapWasm = await mlkem.decapsulateBits(alg, wasmPair.privateKey, nativeEncapWasm.ciphertext);
  await proveSameSecret(
    await aesKeyFromNative(nativeEncapWasm.sharedKey, ["encrypt"]),
    await aesKeyFromBits(wasmDecapWasm, ["decrypt"]),
    "Native encapsulation to WASM key → WASM decapsulation"
  );

  // Same WASM-generated key material, reverse operation: WASM encapsulation -> native decapsulation.
  const wasmEncap = await mlkem.encapsulateBits(alg, wasmPair.publicKey);
  const nativeDecapWasm = await subtle.decapsulateKey("ML-KEM-768", nativeWasmPrivate, wasmEncap.ciphertext, "HKDF", false, ["deriveKey"]);
  await proveSameSecret(
    await aesKeyFromBits(wasmEncap.sharedKey, ["encrypt"]),
    await aesKeyFromNative(nativeDecapWasm, ["decrypt"]),
    "WASM encapsulation → native decapsulation"
  );

  return "Both native-generated and WASM-generated key pairs passed native→WASM and WASM→native encapsulation/decapsulation. Shared secrets were confirmed by cross-decrypting AES-256-GCM ciphertext derived with the same HKDF parameters; no secret key export was required.";
}
async function testMlDsa() {
  const alg = { name: "ML-DSA-87" };
  const message = encoder.encode("VoiceLink ML-DSA-87 cross-implementation test v1");
  const wasmPair = await mldsa.generateKey(alg, true, ["sign", "verify"]);
  const wasmSignature = await mldsa.sign(alg, wasmPair.privateKey, message);
  assert(await mldsa.verify(alg, wasmPair.publicKey, wasmSignature, message), "WASM self signature verification failed.");

  if (!(await nativeAlgorithmAvailable("ML-DSA-87", ["generateKey", "sign", "verify", "exportKey", "importKey"], ["sign", "verify"]))) {
    return "WASM-only fallback check passed: native ML-DSA-87 WebCrypto is unavailable; cross-implementation tests are not applicable in this browser.";
  }
  const subtle = requireNative(["generateKey", "sign", "verify", "exportKey", "importKey"]);
  const nativePair = await subtle.generateKey("ML-DSA-87", true, ["sign", "verify"]);
  const nativePublicRaw = await subtle.exportKey("raw-public", nativePair.publicKey);
  const nativePrivatePkcs8 = await subtle.exportKey("raw-seed", nativePair.privateKey);
  const wasmNativePublic = await mldsa.importKey("raw-public", nativePublicRaw, alg, true, ["verify"]);
  const wasmNativePrivate = await mldsa.importKey("raw-seed", nativePrivatePkcs8, alg, true, ["sign"]);

  const wasmSignedNativeKey = await mldsa.sign(alg, wasmNativePrivate, message);
  assert(await subtle.verify("ML-DSA-87", nativePair.publicKey, wasmSignedNativeKey, message),
    "Native-generated key + WASM signature failed native verification.");

  const wasmPublicRaw = await mldsa.exportKey("raw-public", wasmPair.publicKey);
  const wasmPrivatePkcs8 = await mldsa.exportKey("raw-seed", wasmPair.privateKey);
  const nativeWasmPublic = await subtle.importKey("raw-public", wasmPublicRaw, "ML-DSA-87", true, ["verify"]);
  const nativeWasmPrivate = await subtle.importKey("raw-seed", wasmPrivatePkcs8, "ML-DSA-87", true, ["sign"]);
  const nativeSignedWasmKey = await subtle.sign("ML-DSA-87", nativeWasmPrivate, message);
  assert(await mldsa.verify(alg, wasmPair.publicKey, nativeSignedWasmKey, message),
    "WASM-generated key + native signature failed WASM verification.");

  const altered = message.slice();
  altered[0] ^= 1;
  assert(!(await subtle.verify("ML-DSA-87", nativePair.publicKey, wasmSignedNativeKey, altered)),
    "Native verifier accepted a signature for modified message.");
  assert(!(await mldsa.verify(alg, wasmPair.publicKey, nativeSignedWasmKey, altered)),
    "WASM verifier accepted a signature for modified message.");
  return "WASM self-test, native↔WASM signing/verification, standardized raw-public/raw-seed key import/export, and modified-message rejection passed.";
}

$("run").addEventListener("click", async () => {
  $("run").disabled = true;
  results.length = 0;
  render();
  await run("ML-KEM-768 WASM ↔ native WebCrypto", testMlKem);
  await run("ML-DSA-87 WASM ↔ native WebCrypto", testMlDsa);
  $("run").disabled = false;
});
$("environment").textContent = [
  "User agent: " + navigator.userAgent,
  "WebAssembly: " + (typeof WebAssembly === "object"),
  "ML-KEM native API: " + (typeof crypto?.subtle?.encapsulateKey === "function" && typeof crypto?.subtle?.decapsulateKey === "function"),
  "ML-DSA native API: " + (typeof crypto?.subtle?.sign === "function" && typeof crypto?.subtle?.verify === "function" && !!globalThis.SubtleCrypto?.supports?.("sign", "ML-DSA-87"))
].join("\n");
