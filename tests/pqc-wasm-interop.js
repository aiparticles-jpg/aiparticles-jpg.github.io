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
function assert(condition, message) {
  if (!condition) throw new Error(message);
}
function concatBuffer(value) {
  return value instanceof ArrayBuffer ? value : value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
}

async function testMlKem() {
  const alg = { name: "ML-KEM-768" };
  const wasmPair = await mlkem.generateKey(alg, true, ["encapsulateBits", "decapsulateBits"]);
  const wasmEnc = await mlkem.encapsulateBits(alg, wasmPair.publicKey);
  const wasmDec = await mlkem.decapsulateBits(alg, wasmPair.privateKey, wasmEnc.ciphertext);
  assert(equalBytes(wasmEnc.sharedKey, wasmDec), "WASM self round-trip shared secrets differ.");

  const subtle = requireNative(["generateKey", "encapsulateKey", "decapsulateKey", "exportKey", "importKey"]);
  const nativePair = await subtle.generateKey("ML-KEM-768", true, ["encapsulateKey", "decapsulateKey"]);
  const nativePublicRaw = await subtle.exportKey("raw-public", nativePair.publicKey);
  const nativePrivatePkcs8 = await subtle.exportKey("raw-seed", nativePair.privateKey);
  const wasmNativePublic = await mlkem.importKey("raw-public", nativePublicRaw, alg, true, ["encapsulateBits"]);
  const wasmNativePrivate = await mlkem.importKey("raw-seed", nativePrivatePkcs8, alg, true, ["decapsulateBits"]);

  const nativeToWasm = await mlkem.encapsulateBits(alg, wasmNativePublic);
  const nativeToWasmRecoveredKey = await subtle.decapsulateKey("ML-KEM-768", nativePair.privateKey, nativeToWasm.ciphertext, "HKDF", true, ["deriveKey"]);
  const nativeToWasmRecovered = await subtle.exportKey("raw", nativeToWasmRecoveredKey);
  assert(equalBytes(nativeToWasm.sharedKey, nativeToWasmRecovered), "Native-generated key + WASM encapsulation did not interoperate with native decapsulation.");

  const wasmPublicRaw = await mlkem.exportKey("raw-public", wasmPair.publicKey);
  const wasmPrivatePkcs8 = await mlkem.exportKey("raw-seed", wasmPair.privateKey);
  const nativeWasmPublic = await subtle.importKey("raw-public", wasmPublicRaw, "ML-KEM-768", true, ["encapsulateKey"]);
  const nativeWasmPrivate = await subtle.importKey("raw-seed", wasmPrivatePkcs8, "ML-KEM-768", true, ["decapsulateKey"]);
  const wasmToNative = await subtle.encapsulateKey("ML-KEM-768", nativeWasmPublic, "HKDF", true, ["deriveKey"]);
  const wasmToNativeShared = await subtle.exportKey("raw", wasmToNative.sharedKey);
  const wasmToNativeRecovered = await mlkem.decapsulateBits(alg, wasmPair.privateKey, wasmToNative.ciphertext);
  assert(equalBytes(wasmToNativeShared, wasmToNativeRecovered), "WASM-generated key + native encapsulation did not interoperate with WASM decapsulation.");

  const secret = wasmToNativeRecovered;
  const digest = await crypto.subtle.digest("SHA-256", secret);
  assert(digest.byteLength === 32, "Recovered shared secret could not be processed by native WebCrypto.");
  return "WASM self-test and both interoperability directions passed; native private/public key encodings imported into WASM and vice versa. Secret fingerprint: " + hex(digest).slice(0, 16);
}

async function testMlDsa() {
  const alg = { name: "ML-DSA-87" };
  const message = encoder.encode("VoiceLink ML-DSA-87 cross-implementation test v1");
  const wasmPair = await mldsa.generateKey(alg, true, ["sign", "verify"]);
  const wasmSignature = await mldsa.sign(alg, wasmPair.privateKey, message);
  assert(await mldsa.verify(alg, wasmPair.publicKey, wasmSignature, message), "WASM self signature verification failed.");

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
  return "WASM self-test, native↔WASM signing/verification, standardized raw-public/PKCS8 key import/export, and modified-message rejection passed.";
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
