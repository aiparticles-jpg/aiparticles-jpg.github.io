import test from "node:test";
import assert from "node:assert/strict";
import { buildDiagnosticChunks } from "../js/supabase-client.js";

const byteLength = value => new TextEncoder().encode(value).length;

test("diagnostic chunk builder numbers chunks and preserves each stream's order", () => {
  const app = Array.from({ length: 24 }, (_, index) => "app-event-" + index + "-" + "a".repeat(4000));
  const sw = Array.from({ length: 24 }, (_, index) => "sw-event-" + index + "-" + "b".repeat(4000));
  const chunks = buildDiagnosticChunks(app, sw);
  assert.ok(chunks.length > 1);
  chunks.forEach((chunk, index) => {
    assert.equal(chunk.chunk_index, index + 1);
    assert.equal(chunk.chunk_count, chunks.length);
    assert.ok(chunk.app_log.startsWith(`=== Диагностика: чанк ${index + 1} из ${chunks.length} ===`));
    assert.ok(byteLength(chunk.app_log) + byteLength(chunk.service_worker_log) <= 60 * 1024);
  });
  const rebuiltApp = chunks.flatMap(chunk => chunk.app_log.split("\n").slice(1)).filter(Boolean);
  const rebuiltSw = chunks.flatMap(chunk => chunk.service_worker_log.split("\n")).filter(Boolean);
  assert.deepEqual(rebuiltApp, app);
  assert.deepEqual(rebuiltSw, sw);
});

test("diagnostic chunks split oversized UTF-8 events without exceeding the limit", () => {
  const large = "🌍".repeat(40000);
  const chunks = buildDiagnosticChunks([large], []);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every(chunk => byteLength(chunk.app_log) + byteLength(chunk.service_worker_log) <= 60 * 1024));
  const rebuilt = chunks.map(chunk => chunk.app_log.split("\n").slice(1).join("\n")).join("");
  assert.equal(rebuilt, large);
});

test("empty diagnostic snapshot still creates one numbered chunk", () => {
  const [chunk] = buildDiagnosticChunks([], []);
  assert.equal(chunk.chunk_index, 1);
  assert.equal(chunk.chunk_count, 1);
  assert.match(chunk.app_log, /чанк 1 из 1/);
});
