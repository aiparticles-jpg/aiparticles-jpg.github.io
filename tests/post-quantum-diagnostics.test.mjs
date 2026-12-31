import test from "node:test";
import assert from "node:assert/strict";
import { inspectPostQuantumCapabilities } from "../js/post-quantum-diagnostics.mjs";

test("browser capability report names each VoiceLink cryptographic requirement", async () => {
  const rows = await inspectPostQuantumCapabilities({
    cryptoObject: {
      getRandomValues(bytes) { bytes.fill(7); return bytes; },
      subtle: null
    },
    subtleConstructor: null
  });
  assert.deepEqual(rows.map(row => row.id), [
    "ml-kem-768", "fn-dsa-1024", "ml-dsa-87", "aes-256-gcm", "hkdf-sha-256", "sha-256", "csprng", "tls-pq"
  ]);
  assert.equal(rows.find(row => row.id === "csprng").status, "supported");
  assert.equal(rows.find(row => row.id === "ml-kem-768").status, "unsupported");
  assert.equal(rows.find(row => row.id === "fn-dsa-1024").status, "unsupported");
  assert.equal(rows.find(row => row.id === "ml-dsa-87").status, "unsupported");
  assert.equal(rows.find(row => row.id === "tls-pq").status, "checking");
});

test("browser capability report detects missing CSPRNG without throwing", async () => {
  const rows = await inspectPostQuantumCapabilities({ cryptoObject: {}, subtleConstructor: null });
  assert.equal(rows.find(row => row.id === "csprng").status, "unsupported");
  assert.match(rows.find(row => row.id === "csprng").detail, /не поддерживается/);
});

test("diagnostics UI includes PQC section and uploads its browser capability snapshot", async () => {
  const { readFile } = await import("node:fs/promises");
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
  const contacts = html.indexOf('class="event-log-panel diagnostic-contacts-panel"');
  const pqc = html.indexOf('class="event-log-panel post-quantum-panel"');
  const microphones = html.indexOf('class="event-log-panel microphone-devices-panel"');
  assert.ok(contacts >= 0 && contacts < pqc && pqc < microphones);
  assert.match(html, /id="diagnostic-pqc-status"/);
  assert.match(html, /id="diagnostic-pqc-details"/);
  assert.match(app, /inspectPostQuantumCapabilities/);
  assert.match(app, /post_quantum_capabilities:diagnosticPostQuantumSnapshot/);
  assert.match(app, /refreshPostQuantumDiagnostics\(\)/);
});


test("browser capability report executes an ML-DSA-87 sign/verify round trip", async () => {
  const calls = [];
  const subtle = {
    async generateKey(algorithm, extractable, usages) {
      calls.push(["generateKey", algorithm, extractable, usages]);
      return { privateKey: { type: "private" }, publicKey: { type: "public" } };
    },
    async sign(algorithm, key, data) {
      calls.push(["sign", algorithm, key.type, new TextDecoder().decode(data)]);
      return new Uint8Array([1, 2, 3]);
    },
    async verify(algorithm, key, signature, data) {
      calls.push(["verify", algorithm, key.type, signature.byteLength, new TextDecoder().decode(data)]);
      return true;
    }
  };
  const rows = await inspectPostQuantumCapabilities({
    cryptoObject: { subtle, getRandomValues(bytes) { bytes.fill(1); return bytes; } },
    subtleConstructor: null
  });
  assert.equal(rows.find(row => row.id === "ml-dsa-87").status, "supported");
  assert.deepEqual(calls.slice(0, 3).map(call => call.slice(0, 2)), [
    ["generateKey", "ML-DSA-87"], ["sign", "ML-DSA-87"], ["verify", "ML-DSA-87"]
  ]);
});


test("PQ Crypta TLS probe reports the external browser connection and PQ group", async () => {
  const { inspectPqCryptaTls, PQ_CRYPTA_HANDSHAKE_TIMEOUT_MS } = await import("../js/post-quantum-diagnostics.mjs");
  let request;
  const result = await inspectPqCryptaTls({
    timeoutMs: 25000,
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true, json: async () => ({ facts: { key_exchange: { group: "X25519MLKEM768", post_quantum: true } } }) };
    }
  });
  assert.equal(PQ_CRYPTA_HANDSHAKE_TIMEOUT_MS, 10000);
  assert.equal(request.url, "https://pqcrypta.com/handshake/api.php");
  assert.equal(request.options.credentials, "omit");
  assert.equal(request.options.cache, "no-store");
  assert.equal(result.status, "supported");
  assert.match(result.detail, /X25519MLKEM768/);
  assert.match(result.detail, /не проверка TLS-соединения с VoiceLink/);
});

test("PQ Crypta TLS probe distinguishes classical TLS and service failures", async () => {
  const { inspectPqCryptaTls } = await import("../js/post-quantum-diagnostics.mjs");
  const classical = await inspectPqCryptaTls({
    fetchImpl: async () => ({ ok: true, json: async () => ({ facts: { key_exchange: { group: "x25519", post_quantum: false } } }) })
  });
  assert.equal(classical.status, "unsupported");
  const failed = await inspectPqCryptaTls({ fetchImpl: async () => { throw new Error("offline"); } });
  assert.equal(failed.status, "error");
  assert.match(failed.detail, /offline/);
});

test("PQ Crypta TLS probe aborts on its bounded timeout", async () => {
  const { inspectPqCryptaTls } = await import("../js/post-quantum-diagnostics.mjs");
  let observedSignal;
  const result = await inspectPqCryptaTls({
    timeoutMs: 5,
    fetchImpl: async (_url, options) => {
      observedSignal = options.signal;
      return new Promise((_resolve, reject) => options.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true }));
    }
  });
  assert.equal(observedSignal.aborted, true);
  assert.equal(result.status, "error");
  assert.match(result.detail, /ожидание прекращено/);
});
