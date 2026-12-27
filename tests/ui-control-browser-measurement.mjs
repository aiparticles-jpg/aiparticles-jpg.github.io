import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium, firefox } from "playwright";

const baseURL = process.env.VOICELINK_BASE_URL || "http://127.0.0.1:4173/";
const viewport = {
  width: Number(process.env.VIEWPORT_WIDTH || 360),
  height: Number(process.env.VIEWPORT_HEIGHT || 800)
};
const screenshotDir = process.env.SCREENSHOT_DIR || "artifacts/ui-control";
await mkdir(screenshotDir, { recursive: true });
const initialSelectors = {
  backButton: "#add-by-invitation-screen-back",
  pasteButton: "#paste-contact",
  scanButton: "#scan-qr",
  textarea: "#contact-package"
};
const invitationSelectors = {
  textInput: "#contact-name",
  responseNameInput: "#response-display-name",
  checkbox: "#save-response-display-name",
  primaryButton: "#import-contact"
};
const selectors = { ...initialSelectors, ...invitationSelectors };

async function measure(name, browserType) {
  const browser = await browserType.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport, screen: viewport, deviceScaleFactor: 2, hasTouch: true });
    const page = await context.newPage();
    await page.addInitScript(() => {
      if ("Notification" in window) {
        Object.defineProperty(Notification, "permission", { configurable: true, get: () => "denied" });
        Notification.requestPermission = async () => "denied";
      }
    });
    await page.route("**/functions/v1/redeem-pairwise-invitation", route => route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({ ok: true, contact_surrogate: null })
    }));
    await page.goto(baseURL, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.waitForFunction(() => document.documentElement.dataset.voicelinkBooted === "true", { timeout: 30000 });
    await page.evaluate(() => { localStorage.removeItem("vl.profileDisplayName.v1"); document.querySelector("#profile-display-name").value = ""; });
    await page.locator("#add-contact-fab").waitFor({ state: "visible", timeout: 10000 });
    await page.locator("#add-contact-fab").evaluate(button => button.click());
    await page.locator("#more-contacts-screen").waitFor({ state: "visible", timeout: 10000 });
    assert.equal((await page.locator("#more-contacts-screen-title").textContent()).trim(), "Ещё контакт", name + ": landing title");
    assert.equal((await page.locator("#more-contacts-create-invite span").textContent()).trim(), "Создать приглашение", name + ": create invitation action label");
    assert.equal((await page.locator("#more-contacts-add-by-invitation span").textContent()).trim(), "Принять приглашение", name + ": invitation acceptance action label");
    assert.equal(await page.locator("#more-contacts-create-invite").evaluate(button => (button.compareDocumentPosition(document.querySelector("#more-contacts-add-by-invitation")) & 4) !== 0), true, name + ": create invitation action appears before add by invitation");
    assert.equal(await page.locator("#more-contacts-response-display-name-section").isVisible(), true, name + ": sender-name block shown when profile is empty");
    assert.equal((await page.locator('label[for="more-contacts-response-display-name"]').textContent()).trim(), "Как вас увидит собеседник? (необязательно)", name + ": sender-name label");
    assert.equal((await page.locator("#more-contacts-save-response-display-name-label span").textContent()).trim(), "Сохранить как имя в вашем профиле", name + ": save-to-profile checkbox label");
    await page.locator("#more-contacts-response-display-name").fill("Имя для собеседника");
    assert.equal(await page.locator("#more-contacts-save-response-display-name").isChecked(), true, name + ": save-to-profile checkbox is selected for entered name");
    assert.equal(await page.evaluate(() => localStorage.getItem("vl.profileDisplayName.v1")), null, name + ": sender name is not persisted to profile while typing");
    await page.locator("#more-contacts-save-response-display-name").uncheck();
    await page.locator("#more-contacts-response-display-name").fill("Другое имя");
    assert.equal(await page.evaluate(() => localStorage.getItem("vl.profileDisplayName.v1")), null, name + ": sender name is not persisted when checkbox is unchecked");
    await page.locator("#more-contacts-save-response-display-name").check();
    assert.equal(await page.evaluate(() => localStorage.getItem("vl.profileDisplayName.v1")), null, name + ": checking save option does not persist profile name");
    await page.locator("#more-contacts-screen-back").click();
    await page.locator("#profile-dock-button").click();
    await page.locator("#profile-screen").waitFor({ state: "visible", timeout: 10000 });
    await page.locator("#profile-display-name").fill("Имя профиля");
    await page.locator("#profile-screen-back").click();
    await page.locator("#profile-screen").waitFor({ state: "hidden", timeout: 10000 });
    await page.locator("#add-contact-fab").evaluate(button => button.click());
    await page.locator("#more-contacts-screen").waitFor({ state: "visible", timeout: 10000 });
    await page.locator("#more-contacts-add-by-invitation").click();
    await page.locator("#add-by-invitation-screen").waitFor({ state: "visible", timeout: 10000 });
    await page.locator("#add-by-invitation-screen-back").click();
    await page.locator("#more-contacts-screen").waitFor({ state: "visible", timeout: 10000 });
    await page.locator("#more-contacts-screen-back").click();
    await page.locator("#add-contact-fab").evaluate(button => button.click());
    await page.locator("#more-contacts-screen").waitFor({ state: "visible", timeout: 10000 });
    assert.equal(await page.locator("#more-contacts-response-display-name-section").isVisible(), false, name + ": sender-name block hidden when profile is populated on screen entry");
    await page.evaluate(() => { localStorage.removeItem("vl.profileDisplayName.v1"); document.querySelector("#profile-display-name").value = ""; });
    await page.locator("#more-contacts-screen-back").click();
    await page.locator("#add-contact-fab").evaluate(button => button.click());
    await page.locator("#more-contacts-screen").waitFor({ state: "visible", timeout: 10000 });
    assert.equal(await page.locator("#more-contacts-response-display-name-section").isVisible(), true, name + ": sender-name block returns when profile is empty");
    assert.equal((await page.locator('label[for="more-contacts-contact-name"]').textContent()).trim(), "Как назвать контакт в вашем списке?", name + ": local contact-name label");
    assert.equal(await page.locator("#more-contacts-contact-name").getAttribute("placeholder"), "Например, Иван", name + ": local contact-name placeholder");
    assert.equal(await page.locator("#more-contacts-contact-name").getAttribute("maxlength"), "40", name + ": local contact-name length limit");
    await page.locator("#more-contacts-add-by-invitation").click();
    await page.locator("#add-by-invitation-screen").waitFor({ state: "visible", timeout: 10000 });
    assert.equal((await page.locator("#add-by-invitation-screen-title").textContent()).trim(), "Принять приглашение", name + ": invitation-entry title");
    const fontDiagnostics = await page.evaluate(async () => {
      const loaded = await document.fonts.load('700 13px "DM Sans"');
      await document.fonts.ready;
      return {
        status: document.fonts.status,
        loadedFaces: loaded.map(face => ({ family: face.family, weight: face.weight, status: face.status })),
        availableFaces: Array.from(document.fonts, face => ({ family: face.family, weight: face.weight, status: face.status }))
      };
    });

    const readControls = async requested => page.evaluate(requested => Object.fromEntries(Object.entries(requested).map(([key, selector]) => {
      const el = document.querySelector(selector);
      if (!el) throw new Error("Missing control: " + selector);
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (cs.display === "none" || r.width === 0 || r.height === 0) {
        throw new Error(key + " is not visible in its actual Add Contact state");
      }
      const matchingRules = [];
      if (key === "primaryButton") {
        for (const sheet of Array.from(document.styleSheets)) {
          try {
            for (const rule of Array.from(sheet.cssRules)) {
              if (rule.selectorText && rule.selectorText.includes("#import-contact")) {
                let matches = false;
                try { matches = el.matches(rule.selectorText); } catch {}
                if (matches) matchingRules.push({
                  selector: rule.selectorText,
                  background: rule.style.background,
                  backgroundColor: rule.style.backgroundColor,
                  color: rule.style.color
                });
              }
            }
          } catch {}
        }
      }
      return [key, {
        selector, matchingRules, disabled: Boolean(el.disabled), matchesDisabled: el.matches(":disabled"), fontFamily: cs.fontFamily.replaceAll('"', ""), fontSize: cs.fontSize,
        lineHeight: cs.lineHeight, fontWeight: cs.fontWeight, letterSpacing: cs.letterSpacing,
        padding: cs.padding, borderWidth: cs.borderTopWidth, borderStyle: cs.borderTopStyle,
        borderColor: cs.borderTopColor, borderRadius: cs.borderRadius,
        color: cs.color, backgroundColor: cs.backgroundColor, opacity: cs.opacity,
        appearance: cs.appearance,
        inlineBackground: el.style.backgroundColor,
        rect: { x: +r.x.toFixed(2), y: +r.y.toFixed(2), width: +r.width.toFixed(2), height: +r.height.toFixed(2) }
      }];
    })), requested);

    const layoutDiagnostics = await page.evaluate(() => {
      const read = selector => {
        const el = document.querySelector(selector);
        const cs = getComputedStyle(el), r = el.getBoundingClientRect();
        return {
          selector, text: el.textContent.trim(), className: el.className,
          display: cs.display, width: cs.width, flex: cs.flex, flexBasis: cs.flexBasis,
          flexDirection: cs.flexDirection, justifyContent: cs.justifyContent,
          rect: { x: +r.x.toFixed(2), width: +r.width.toFixed(2), height: +r.height.toFixed(2) }
        };
      };
      const button = document.querySelector("#paste-contact");
      const canvas = document.createElement("canvas"), ctx = canvas.getContext("2d");
      ctx.font = getComputedStyle(button).font;
      return {
        innerWidth: window.innerWidth, devicePixelRatio: window.devicePixelRatio,
        mobileMediaQuery: matchMedia("(max-width: 520px)").matches,
        pasteText: button.textContent.trim(),
        cyrillicTextWidth: ctx.measureText(button.textContent.trim()).width,
        latinTextWidth: ctx.measureText("Paste").width,
        row: read(".contact-package-row"),
        actions: read(".contact-package-actions"),
        pasteButton: read("#paste-contact"),
        scanButton: read("#scan-qr")
      };
    });
    const controls = await readControls(initialSelectors);
    // Capture the first More Contacts stage: the user pastes the invitation URL here,
    // before validation reveals the contact-name form.
    await page.screenshot({ path: `${screenshotDir}/${name.toLowerCase()}-add-by-invitation-url-input.png`, fullPage: true, animations: "disabled" });
    // Exercise the real invitation-input flow to reveal the name fields.
    const invitationId = "A".repeat(43);
    await page.locator("#contact-package").fill("https://example.test/#invitation=" + invitationId);
    await page.locator("#add-contact-screen").waitFor({ state: "visible", timeout: 10000 });
    assert.equal(await page.locator("#more-contacts-screen").isVisible(), false, name + ": validation must switch to a separate name screen");
    assert.equal((await page.locator("#add-contact-screen-title").textContent()).trim(), "Добавить контакт");
    await page.locator("#add-contact-screen-back").click();
    await page.locator("#add-by-invitation-screen").waitFor({ state: "visible", timeout: 10000 });
    assert.equal(await page.locator("#contact-package").inputValue(), "https://example.test/#invitation=" + invitationId, name + ": Back must preserve the invitation URL");
    await page.locator("#contact-package").fill("https://example.test/#invitation=" + invitationId);
    await page.locator("#add-contact-screen").waitFor({ state: "visible", timeout: 10000 });
    await page.locator("#contact-name").waitFor({ state: "visible", timeout: 10000 });
    await page.locator("#response-display-name").fill("Проверка");
    await page.locator("#response-display-name").dispatchEvent("input");
    await page.locator("#save-response-display-name-label").waitFor({ state: "visible", timeout: 10000 });
    // Measure the real form with its primary action in the disabled visual state.
    await page.locator("#import-contact").evaluate(button => { button.disabled = true; });
    await page.waitForTimeout(200); // Let the 150ms disabled background transition settle.
    await page.evaluate(() => document.fonts.ready);
    Object.assign(controls, await readControls(invitationSelectors));
    assert.equal(controls.primaryButton.opacity, "0.3", name + ": disabled Add button must use exactly 30% opacity (70% transparency)");
    const addButtonLayout = await page.locator("#import-contact").evaluate(button => {
      const style = getComputedStyle(button);
      const icon = button.querySelector(".import-contact-icon");
      const label = button.querySelector("span");
      const buttonRect = button.getBoundingClientRect();
      const iconRect = icon.getBoundingClientRect();
      const labelRect = label.getBoundingClientRect();
      return {
        display: style.display,
        alignItems: style.alignItems,
        justifyContent: style.justifyContent,
        gap: style.gap,
        iconCenterY: iconRect.top + iconRect.height / 2,
        labelCenterY: labelRect.top + labelRect.height / 2,
        buttonCenterY: buttonRect.top + buttonRect.height / 2,
        iconRight: iconRect.right,
        labelLeft: labelRect.left
      };
    });
    assert.equal(addButtonLayout.display, "flex", name + ": Add button contents must use a flex row even while disabled");
    assert.equal(addButtonLayout.alignItems, "center", name + ": Add button icon and label must share a vertical center");
    assert.equal(addButtonLayout.justifyContent, "center", name + ": Add button icon and label group must be centered together");
    assert.ok(Math.abs(addButtonLayout.iconCenterY - addButtonLayout.labelCenterY) <= 1,
      name + ": Add button icon and label must be vertically aligned");
    assert.ok(Math.abs(addButtonLayout.iconCenterY - addButtonLayout.buttonCenterY) <= 1,
      name + ": Add button content group must be centered vertically");
    assert.ok(addButtonLayout.labelLeft >= addButtonLayout.iconRight,
      name + ": Add button label must follow the icon, not overlap it");

    const contactActionGaps = await page.evaluate(() => {
      document.querySelector("#response-display-name-section").classList.add("hidden");
      const screens = ["#more-contacts-screen", "#add-by-invitation-screen", "#add-contact-screen", "#contact-edit-screen", "#invitation-screen"];
      const showOnly = selector => {
        for (const screen of screens) document.querySelector(screen).classList.add("hidden");
        document.querySelector(selector).classList.remove("hidden");
      };
      const gap = (fieldSelector, actionSelector) => {
        const fieldRect = document.querySelector(fieldSelector).getBoundingClientRect();
        const actionRect = document.querySelector(actionSelector).getBoundingClientRect();
        return +(actionRect.top - fieldRect.bottom).toFixed(2);
      };
      showOnly("#add-contact-screen");
      const addContact = gap("#contact-name", "#import-contact");
      showOnly("#contact-edit-screen");
      document.querySelector("#contact-edit-tools").classList.remove("hidden");
      const editContact = gap("#edit-contact-name", "#save-contact-name");
      showOnly("#invitation-screen");
      const invitationShare = gap("#invite-url", "#share-invite");
      return { addContact, editContact, invitationShare };
    });
    for (const [flow, measured] of Object.entries(contactActionGaps)) {
      assert.ok(Math.abs(measured - 10) <= 0.05,
        name + ": " + flow + " field-to-action gap must be 10 CSS px, got " + measured);
    }

    await page.evaluate(() => document.querySelector("#response-display-name-section").classList.add("hidden"));
    const captureScreen = async (screen, filename) => {
      await page.evaluate(({ screen }) => {
        for (const selector of ["#more-contacts-screen", "#add-by-invitation-screen", "#add-contact-screen", "#contact-edit-screen", "#invitation-screen"]) {
          document.querySelector(selector).classList.add("hidden");
        }
        document.querySelector(screen).classList.remove("hidden");
      }, { screen });
      await page.waitForTimeout(180);
      await page.screenshot({ path: `${screenshotDir}/${name.toLowerCase()}-${filename}.png`, fullPage: true, animations: "disabled" });
    };
    await page.evaluate(() => {
      document.querySelector("#contact-edit-tools").classList.remove("hidden");
      document.querySelector("#edit-contact-name").value = "Иван";
      document.querySelector("#save-contact-name").disabled = false;
    });
    await captureScreen("#contact-edit-screen", "edit-contact");
    await page.evaluate(() => {
      document.querySelector("#invite-url").textContent = "https://voicelink.example/#invite=ПРИМЕР";
      document.querySelector("#share-invite").disabled = false;
      document.querySelector("#invitation-screen-status").textContent = "Ссылка скопирована.";
    });
    const copiedStatusSpacing = await page.locator("#invitation-screen-status").evaluate(el => {
      const cs = getComputedStyle(el);
      return { marginTop: cs.marginTop, marginBottom: cs.marginBottom };
    });
    assert.deepEqual(copiedStatusSpacing, { marginTop: "8px", marginBottom: "9px" }, name + ": copied-link feedback spacing");
    await captureScreen("#invitation-screen", "invitation-share-copied");

    await page.evaluate(() => {
      document.querySelector("#more-contacts-invitation-status").textContent = "Создаём приглашение…";
    });
    const creationStatusSpacing = await page.locator("#more-contacts-invitation-status").evaluate(el => {
      const cs = getComputedStyle(el);
      return { marginTop: cs.marginTop, marginBottom: cs.marginBottom, stackGap: getComputedStyle(el.parentElement).rowGap };
    });
    assert.deepEqual(creationStatusSpacing, { marginTop: "0px", marginBottom: "0px", stackGap: "18px" }, name + ": shared action-stack spacing");
    await captureScreen("#more-contacts-screen", "invitation-creation-status");

    // Two real browser tabs race to save the same display name. Exactly one
    // IndexedDB readwrite transaction may commit; the other must see the winner.
    const secondTab=await context.newPage();
    await secondTab.goto(baseURL,{waitUntil:"domcontentloaded",timeout:30000});
    await secondTab.waitForFunction(()=>document.documentElement.dataset.voicelinkBooted==="true",{timeout:30000});
    const raceStart=Date.now()+300;
    const saveRace=(targetPage,surrogate)=>targetPage.evaluate(async ({start,surrogate})=>{
      const store=await import("./js/local-store.js?v=95");
      await store.initializeLocalStore();
      await new Promise(resolve=>setTimeout(resolve,Math.max(0,start-Date.now())));
      try{
        await store.savePairwiseContact({contact_surrogate:surrogate,display_name:"Одно имя из двух вкладок"});
        return "saved";
      }catch(error){return error.message||String(error)}
    },{start:raceStart,surrogate});
    const raceResults=await Promise.all([
      saveRace(page,"00000000000000a1"),
      saveRace(secondTab,"00000000000000a2")
    ]);
    assert.deepEqual(raceResults.sort(),["pairwise_contact_name_conflict","saved"],
      name+": simultaneous saves from two tabs must serialize and reject the duplicate name");
    await secondTab.close();

    await context.close();
    return { browser: name, viewport, deviceScaleFactor: 2, fontDiagnostics, layoutDiagnostics, controls };
  } finally { await browser.close(); }
}

const results = await Promise.all([measure("Chromium", chromium), measure("Firefox", firefox)]);
console.log(JSON.stringify(results, null, 2));
const [chromiumResult, firefoxResult] = results;
for (const key of Object.keys(selectors)) {
  const a = chromiumResult.controls[key], b = firefoxResult.controls[key];
  for (const property of ["fontFamily", "fontSize", "lineHeight", "fontWeight", "letterSpacing", "padding", "borderWidth", "borderStyle", "borderColor", "borderRadius"]) {
    assert.equal(a[property], b[property], key + ": " + property + " differs between Chromium and Firefox");
  }
  for (const dimension of ["width", "height"]) {
    assert.ok(Math.abs(a.rect[dimension] - b.rect[dimension]) <= 0.05,
      key + ": rect." + dimension + " differs by more than 0.05 CSS px");
  }
}
for (const result of results) {
  assert.ok(Math.abs(result.controls.pasteButton.rect.width - result.controls.scanButton.rect.width) <= 0.05,
    result.browser + ": Paste and QR buttons must have equal widths at every viewport");
}
assert.equal(chromiumResult.controls.primaryButton.opacity, "0.3");
assert.equal(firefoxResult.controls.primaryButton.opacity, "0.3");
