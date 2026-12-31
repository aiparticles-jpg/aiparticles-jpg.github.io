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
  assert.equal(rows.find(row => row.id === "tls-pq").status, "unknown");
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
