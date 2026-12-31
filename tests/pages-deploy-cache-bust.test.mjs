// Regression guard for complete Pages release cache-key propagation.
import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const workflow = await readFile(new URL("../.github/workflows/deploy-voicelink-pages.yml", import.meta.url), "utf8");
const index = await readFile(new URL("../index.html", import.meta.url), "utf8");
const app = await readFile(new URL("../js/app.js", import.meta.url), "utf8");

async function listModuleFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await listModuleFiles(path));
    else if (entry.isFile() && /\.(?:js|mjs)$/.test(entry.name)) files.push(path);
  }
  return files;
}

const moduleFiles = await listModuleFiles(fileURLToPath(new URL("../js/", import.meta.url)));
const moduleSources = await Promise.all(moduleFiles.map(async path => ({
  path,
  source: await readFile(path, "utf8")
})));

test("page reload checks immediately; tab activation checks at most once per 24 hours", () => {
  assert.ok(app.includes("APP_VERSION_CHECK_INTERVAL_MS=24*60*60*1000"));
  assert.ok(app.includes("async function checkPublishedAppVersion(force=false)"));
  assert.ok(app.includes("void checkPublishedAppVersion(true)"));
  assert.ok(app.includes("if(appVersionCheckRunning||(!force&&!shouldCheckPublishedAppVersion()))return;"));
  assert.ok(app.includes('document.addEventListener("visibilitychange",handleAppVersionTabActivation)'));
  assert.ok(app.includes('window.addEventListener("focus",handleAppVersionTabActivation)'));
  assert.ok(!app.includes("setInterval(handleAppVersionTabActivation"));
  assert.match(app, /if\\(!isVoiceLinkCallActive\\(\\)\\)window\\.location\\.reload\\(\\)/);
});

test("Pages deployment cache-busts the HTML bootstrap entrypoint", () => {
  assert.match(index, /src="\.\/js\/bootstrap\.js\?v=/);
  assert.match(workflow, /bootstrap_count != 1/);
});

test("Pages deployment rewrites local JS and MJS URLs throughout the module graph", () => {
  assert.match(workflow, /Path\("js"\)\.rglob\("\*"\)/);
  assert.match(workflow, /source_path\.suffix not in \{"\.js", "\.mjs"\}/);
  assert.match(workflow, /local_js_url = re\.compile/);
  assert.match(workflow, /local_js_url\.subn/);
  assert.match(workflow, /\?v=\{cache_version\}/);
  assert.match(workflow, /rewritten_urls == 0/);

  const localJsUrl = /(["'])((?:\.\/|\/)[^"']*?\.(?:js|mjs))\?v=[^"']+\1/g;
  const refs = [];
  for (const file of moduleSources) {
    for (const match of file.source.matchAll(localJsUrl)) {
      refs.push({ path: file.path, url: match[2] });
    }
  }

  assert.ok(refs.length >= 20, `Expected the complete module graph to contain many versioned local URLs; found ${refs.length}`);
  const workerRefs = refs.filter(item =>
    item.url.includes("sharedworker-inbox-entry.js") ||
    item.url.includes("dedicatedworker-inbox-runtime.js") ||
    item.url.includes("sharedworker-inbox-runtime.js")
  );
  assert.ok(workerRefs.some(item => item.url.includes("sharedworker-inbox-entry.js")), "SharedWorker entrypoint must be covered");
  assert.ok(workerRefs.some(item => item.url.includes("dedicatedworker-inbox-runtime.js")), "DedicatedWorker entrypoint must be covered");
  assert.ok(workerRefs.some(item => item.url.includes("sharedworker-inbox-runtime.js")), "Shared runtime import must be covered");

  const releaseKey = "regression-release-key";
  for (const file of moduleSources) {
    const rewritten = file.source.replace(localJsUrl, (_whole, quote, url) => `${quote}${url}?v=${releaseKey}${quote}`);
    const rewrittenRefs = [...rewritten.matchAll(localJsUrl)];
    const originalRefs = [...file.source.matchAll(localJsUrl)];
    assert.equal(rewrittenRefs.length, originalRefs.length, `Every local JS URL in ${file.path} must remain discoverable`);
    for (const match of rewrittenRefs) {
      assert.equal(match[0], `${match[1]}${match[2]}?v=${releaseKey}${match[1]}`);
    }
  }
});

test("external CDN module URLs are outside the local rewrite pattern", () => {
  const app = moduleSources.find(file => file.path.endsWith("/app.js"))?.source || "";
  const externalUrl = app.match(/https:\/\/cdn\.jsdelivr\.net\/npm\/jsqr[^"']*/)?.[0];
  assert.ok(externalUrl, "Expected the external jsQR CDN import");
  assert.equal(/(["'])((?:\.\/|\/)[^"']*?\.(?:js|mjs))\?v=[^"']+\1/.test(externalUrl), false);
});
