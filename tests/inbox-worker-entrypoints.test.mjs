import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const core = await readFile(new URL("../js/sharedworker-inbox-runtime.js", import.meta.url), "utf8");
const shared = await readFile(new URL("../js/sharedworker-inbox-entry.js", import.meta.url), "utf8");
const dedicated = await readFile(new URL("../js/dedicatedworker-inbox-runtime.js", import.meta.url), "utf8");
const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");
const bootstrap = await readFile(new URL("../js/bootstrap.js", import.meta.url), "utf8");
const html = await readFile(new URL("../index.html", import.meta.url), "utf8");

test("SharedWorker and DedicatedWorker attach the same Inbox runtime", () => {
  assert.match(core, /export function attachInboxPort\(port\)/);
  assert.match(core, /port\.addEventListener\("message"/);
  assert.match(shared, /attachInboxPort\(event\.ports\[0\]\)/);
  assert.match(dedicated, /attachInboxPort\(self\)/);
  assert.match(shared, /sharedworker-inbox-runtime\.js/);
  assert.match(dedicated, /sharedworker-inbox-runtime\.js/);
  assert.doesNotMatch(shared + dedicated, /createClient|fetchPairwiseInboxV2|retryPairwiseOutboxMessagesV2/);
});

test("app selects SharedWorker when available and DedicatedWorker otherwise", () => {
  assert.match(app, /new URLSearchParams\(window\.location\.search\)\.get\("worker"\)==="dedicated"/);
  assert.match(app, /if\(!forceDedicatedInboxWorker&&typeof SharedWorker==="function"\)[\s\S]*?new SharedWorker\(/);
  assert.match(app, /else if\(typeof Worker==="function"\)[\s\S]*?new Worker\("\.\/js\/dedicatedworker-inbox-runtime\.js/);
  assert.match(app, /else if\(typeof Worker==="function"\)[\s\S]*?new Worker\("\.\/js\/dedicatedworker-inbox-runtime\.js/);
  assert.match(app, /sharedInboxPort\.start\?\.\(\)/);
  assert.match(app, /sharedInboxWorkerKind==="dedicated"\)sharedInboxWorker\?\.terminate/);
});

test("diagnostics expose the active Inbox Worker mode", () => {
  assert.match(html, /Inbox Worker: <strong id="inbox-worker-status">Ожидает запуска<\/strong>/);
  assert.match(app, /inboxWorkerStatus:\$\("inbox-worker-status"\)/);
  assert.match(app, /message\.type==="READY"[\s\S]*?setServiceStatus\(els\.inboxWorkerStatus,sharedInboxWorkerKind==="shared"\?"SharedWorker":"DedicatedWorker"\)/);
  assert.match(app, /message\.type==="WORKER_ERROR"[\s\S]*?setServiceStatus\(els\.inboxWorkerStatus,"Ошибка работы"\)/);
});

test("DedicatedWorker startup remains protected by the existing Web Lock", () => {
  assert.match(bootstrap, /if \(!navigator\.locks\?\.request\)/);
  assert.match(bootstrap, /navigator\.locks\.request\([\s\S]*?STARTUP_LOCK/);
  assert.match(bootstrap, /forceDedicated = search.get\("worker"\) === "dedicated"/);
  assert.match(bootstrap, /sharedMultiTabSupported = !forceDedicated && typeof SharedWorker === "function" && !!navigator\.locks\?\.request/);
});

test("secondary-tab invitation is handed to the active DedicatedWorker owner", () => {
  assert.match(bootstrap, /vl\.pendingExternalInvitation\.v1/);
  assert.match(bootstrap, /showAlreadyOpenMessage\("Ссылка-приглашение обработана другой вкладкой\\n"\)/);
  assert.match(app, /window\.addEventListener\("storage"/);
  assert.match(app, /openExternalInvitationUrl\(pendingExternalInvitationUrl\)/);
  assert.match(app, /validateContactInvitation\(els\.contactPackage\.value,"Переданная ссылка-приглашение"\)/);
});
