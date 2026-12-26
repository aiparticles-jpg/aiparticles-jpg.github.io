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
  backButton: "#add-contact-screen-back",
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
    await page.locator("#add-contact-fab").waitFor({ state: "visible", timeout: 10000 });
    await page.locator("#add-contact-fab").evaluate(button => button.click());
    await page.locator("#add-contact-screen").waitFor({ state: "visible", timeout: 10000 });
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
    // Exercise the real invitation-input flow to reveal the name fields.
    const invitation = {
      version: "2026-12-25",
      invitation_id: "A".repeat(43),
      invitation_payload_ciphertext: "v1." + "B".repeat(16) + "." + "C".repeat(120)
    };
    const encoded = btoa(JSON.stringify(invitation)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
    await page.locator("#contact-package").fill("https://example.test/#contact=" + encoded);
    await page.locator("#contact-invitation-details").waitFor({ state: "visible", timeout: 10000 });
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

    await page.screenshot({ path: `${screenshotDir}/${name.toLowerCase()}-add-contact.png`, fullPage: true, animations: "disabled" });

    // Exercise both real call-toggle states in the actual call-screen DOM.
    const callState = async enabled => page.evaluate(async enabled => {
      document.querySelector("#add-contact-screen").classList.add("hidden");
      document.querySelector("#call-screen").classList.remove("hidden");
      document.querySelector("#hangup").classList.add("hidden");
      for (const id of ["answer-incoming","dismiss-incoming","reject-incoming","mic-toggle","speaker-toggle","camera-toggle"]) {
        const button=document.querySelector("#"+id);button.classList.remove("hidden");button.disabled=false;
      }
      const states=[
        ["mic-toggle","muted",!enabled,"Микрофон",enabled?" включен":" выключен"],
        ["speaker-toggle","enabled",enabled,"Динамик",enabled?" включен":" выключен"],
        ["camera-toggle","enabled",enabled,"Камера",enabled?" включена":" выключена"]
      ];
      for(const [id,key,value,label,suffix] of states){
        const button=document.querySelector("#"+id);button.dataset[key]=String(value);
        button.setAttribute("aria-pressed",id==="mic-toggle"?String(!enabled):String(enabled));
        button.setAttribute("aria-label",label+suffix);button.dataset.caption=label+"\n"+suffix.trim();
      }
      await new Promise(resolve=>setTimeout(resolve,150));
      const read=id=>{
        const el=document.querySelector("#"+id),cs=getComputedStyle(el),after=getComputedStyle(el,"::after"),r=el.getBoundingClientRect();
        return {background:cs.backgroundColor,color:cs.color,captionColor:after.color,caption:el.dataset.caption,
          rect:{left:+r.left.toFixed(2),right:+r.right.toFixed(2),top:+r.top.toFixed(2),width:+r.width.toFixed(2)}};
      };
      return {display:getComputedStyle(document.querySelector(".contact-call-actions")).display,
        controls:Object.fromEntries(["mic-toggle","speaker-toggle","camera-toggle"].map(id=>[id,read(id)])),
        actions:["answer-incoming","dismiss-incoming","reject-incoming","mic-toggle","speaker-toggle","camera-toggle"].map(id=>{const el=document.querySelector("#"+id),r=el.getBoundingClientRect();return {id,hidden:el.classList.contains("hidden"),left:r.left,right:r.right}})};
    },enabled);
    const callOff=await callState(false);
    await page.waitForTimeout(150);
    await page.screenshot({path:`${screenshotDir}/${name.toLowerCase()}-call-controls-off.png`,fullPage:true,animations:"disabled"});
    const callOn=await callState(true);
    await page.waitForTimeout(150);
    await page.screenshot({path:`${screenshotDir}/${name.toLowerCase()}-call-controls-on.png`,fullPage:true,animations:"disabled"});
    for(const id of ["mic-toggle","speaker-toggle","camera-toggle"]){
      assert.equal(callOff.controls[id].background,"rgb(34, 48, 69)",name+": "+id+" off surface");
      assert.equal(callOff.controls[id].color,"rgb(145, 162, 187)",name+": "+id+" off icon");
      assert.equal(callOff.controls[id].captionColor,"rgb(145, 162, 187)",name+": "+id+" off caption");
      assert.equal(callOn.controls[id].color,"rgb(255, 255, 255)",name+": "+id+" on icon");
      assert.equal(callOn.controls[id].captionColor,"rgb(255, 255, 255)",name+": "+id+" on caption");
      assert.notEqual(callOn.controls[id].background,callOff.controls[id].background,name+": "+id+" on/off surfaces must differ");
    }
    if(viewport.width<=520){
      assert.equal(callOff.display,"grid",name+": mobile call controls must use a three-column grid");
      for(const action of callOff.actions)assert.ok(!action.hidden&&action.left>=0&&action.right<=viewport.width,name+": "+action.id+" must fit the mobile call screen");
    }

    // Edit Contact uses the same field-to-action distance as Add Contact.
    await page.evaluate(()=>{
      document.querySelector("#call-screen").classList.add("hidden");
      document.querySelector("#contact-edit-screen").classList.remove("hidden");
      document.querySelector("#contact-edit-tools").classList.remove("hidden");
      document.querySelector("#edit-contact-name").value="Тест";
    });
    const editLayout=await page.evaluate(()=>{
      const input=document.querySelector("#edit-contact-name"),button=document.querySelector("#save-contact-name");
      return {gap:+(button.getBoundingClientRect().top-input.getBoundingClientRect().bottom).toFixed(2),
        fieldStatus:!!document.querySelector("#edit-contact-name-status"),buttonStatus:!!document.querySelector("#save-contact-name-status")};
    });
    assert.equal(editLayout.gap,9,name+": Edit Contact field-to-button gap must match Add Contact");
    assert.equal(editLayout.fieldStatus,true,name+": field-level duplicate-name status must exist");
    assert.equal(editLayout.buttonStatus,true,name+": save-time duplicate-name status must exist");
    await page.screenshot({path:`${screenshotDir}/${name.toLowerCase()}-edit-contact.png`,fullPage:true,animations:"disabled"});

    // Live duplicate check: seed a real local contact, type its name in Edit
    // Contact, and require the inline warning plus disabled Save.
    await page.evaluate(async()=>{
      const store=await import("./js/local-store.js?v=93");
      await store.initializeLocalStore();
      await store.savePairwiseContact({contact_surrogate:"00000000000000a0",display_name:"Занятое имя"});
      const input=document.querySelector("#edit-contact-name");
      input.value="Занятое имя";input.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await page.waitForFunction(()=>document.querySelector("#edit-contact-name-status").textContent==="Такой контакт уже существует.");
    const duplicateEdit=await page.evaluate(()=>({
      message:document.querySelector("#edit-contact-name-status").textContent,
      visible:!document.querySelector("#edit-contact-name-status").classList.contains("hidden"),
      saveDisabled:document.querySelector("#save-contact-name").disabled
    }));
    assert.equal(duplicateEdit.message,"Такой контакт уже существует.");
    assert.equal(duplicateEdit.visible,true);
    assert.equal(duplicateEdit.saveDisabled,true);
    await page.evaluate(()=>{
      document.querySelector("#contact-edit-screen").classList.remove("hidden");
      document.querySelector("#contact-edit-tools").classList.remove("hidden");
      document.querySelector("#edit-contact-name-status").classList.remove("hidden");
      document.querySelector("#save-contact-name").disabled=true;
    });
    await page.screenshot({path:`${screenshotDir}/${name.toLowerCase()}-edit-contact-duplicate.png`,fullPage:true,animations:"disabled"});

    // Two real browser tabs race to save the same display name. Exactly one
    // IndexedDB readwrite transaction may commit; the other must see the winner.
    const secondTab=await context.newPage();
    await secondTab.goto(baseURL,{waitUntil:"domcontentloaded",timeout:30000});
    await secondTab.waitForFunction(()=>document.documentElement.dataset.voicelinkBooted==="true",{timeout:30000});
    const raceStart=Date.now()+300;
    const saveRace=(targetPage,surrogate)=>targetPage.evaluate(async ({start,surrogate})=>{
      const store=await import("./js/local-store.js?v=93");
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
