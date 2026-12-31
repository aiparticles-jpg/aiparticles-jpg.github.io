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
    "ml-kem-768", "fn-dsa-1024", "aes-256-gcm", "hkdf-sha-256", "sha-256", "csprng", "tls-pq"
  ]);
  assert.equal(rows.find(row => row.id === "csprng").status, "supported");
  assert.equal(rows.find(row => row.id === "ml-kem-768").status, "unsupported");
  assert.equal(rows.find(row => row.id === "fn-dsa-1024").status, "unsupported");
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
