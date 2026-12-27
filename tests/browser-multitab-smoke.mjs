import assert from "node:assert/strict";
import { chromium } from "playwright";

const baseURL = process.env.VOICELINK_BASE_URL || "http://127.0.0.1:4173/tests/multitab-harness.html";
const browser = await chromium.launch({ headless: true });

async function makeContext({ hideSharedWorker = true } = {}) {
  const context = await browser.newContext();
  await context.addInitScript(({ hideSharedWorker }) => {
    if (hideSharedWorker) Object.defineProperty(window, "SharedWorker", { configurable: true, value: undefined });
  }, { hideSharedWorker });
  await context.route(/\\/js\\/app\\.js\\?/, route => route.fulfill({
    status: 200,
    contentType: "text/javascript",
    body: `
      window.__voiceLinkAppStarted = (window.__voiceLinkAppStarted || 0) + 1;
      document.documentElement.dataset.voicelinkBooted = "true";
      window.addEventListener("storage", event => {
        if (event.key !== "vl.pendingExternalInvitation.v1" || !event.newValue) return;
        const payload = JSON.parse(event.newValue);
        window.__receivedInvitationUrl = payload.url;
      });
    `
  }));
  return context;
}

async function open(context, suffix = "") {
  const page = await context.newPage();
  await page.goto(baseURL + suffix, { waitUntil: "domcontentloaded" });
  return page;
}

try {
  // A DedicatedWorker owner starts once; a second ordinary tab must not start the app.
  {
    const context = await makeContext();
    const first = await open(context, "?worker=dedicated");
    await first.waitForFunction(() => window.__voiceLinkAppStarted === 1);
    const second = await open(context);
    await second.locator("#vl-startup-failure").waitFor({ state: "visible" });
    assert.match(await second.locator("#vl-startup-failure h1").innerText(), /VoiceLink уже открыт/);
    assert.equal(await second.evaluate(() => window.__voiceLinkAppStarted || 0), 0);
    assert.equal(await first.evaluate(() => window.__voiceLinkAppStarted), 1);

    // An external invitation opened in a new tab is handed to the existing owner.
    const inviteUrl = "https://aiparticles-jpg.github.io/#invitation=test-invitation";
    const inviteTab = await open(context, "#invitation=test-invitation");
    await inviteTab.locator("#vl-startup-failure").waitFor({ state: "visible" });
    assert.equal(await inviteTab.locator("#vl-startup-failure h1").innerText(), "Приглашение передано");
    await first.waitForFunction(() => !!window.__receivedInvitationUrl);
    assert.equal(await first.evaluate(() => window.__receivedInvitationUrl), new URL("#invitation=test-invitation", baseURL).href);
    assert.equal(await inviteTab.evaluate(() => window.__voiceLinkAppStarted || 0), 0);

    // Once the owner closes, a previously blocked tab can become the new owner.
    await first.close();
    const next = await open(context);
    await next.waitForFunction(() => window.__voiceLinkAppStarted === 1);
    assert.equal(await next.evaluate(() => window.__voiceLinkAppStarted), 1);
    await context.close();
  }

  // A browser that supports SharedWorker must still honor the lock when DedicatedWorker is forced.
  {
    const context = await makeContext({ hideSharedWorker: false });
    const first = await open(context, "?worker=dedicated");
    const sharedWorkerAvailable = await first.evaluate(() => typeof SharedWorker === "function");
    if (sharedWorkerAvailable) {
      await first.waitForFunction(() => window.__voiceLinkAppStarted === 1);
      const second = await open(context, "?worker=dedicated");
      await second.locator("#vl-startup-failure").waitFor({ state: "visible" });
      assert.equal(await second.evaluate(() => window.__voiceLinkAppStarted || 0), 0,
        "Forced DedicatedWorker must not bypass the lock when SharedWorker exists");
    }
    await context.close();
  }

  // Simultaneous DedicatedWorker page starts: Web Locks must select exactly one owner.
  {
    const context = await makeContext();
    const [first, second] = await Promise.all([open(context, "?worker=dedicated"), open(context, "?worker=dedicated")]);
    await Promise.any([
      first.waitForFunction(() => window.__voiceLinkAppStarted === 1),
      second.waitForFunction(() => window.__voiceLinkAppStarted === 1)
    ]);
    await Promise.all([
      first.waitForFunction(() => document.documentElement.dataset.voicelinkBooted === "true"),
      second.waitForFunction(() => document.documentElement.dataset.voicelinkBooted === "true")
    ]);
    const starts = await Promise.all([first, second].map(page => page.evaluate(() => window.__voiceLinkAppStarted || 0)));
    assert.equal(starts.reduce((sum, value) => sum + value, 0), 1, "Exactly one simultaneous tab must own the DedicatedWorker runtime");
    await context.close();
  }

  console.log("PASS: DedicatedWorker lock, ordinary second tab, invitation handoff, owner close/restart, and simultaneous startup.");
} finally {
  await browser.close();
}
