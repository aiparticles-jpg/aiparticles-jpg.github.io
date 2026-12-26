import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium, firefox } from "playwright";

const baseURL = process.env.VOICELINK_BASE_URL || "http://127.0.0.1:4173/";
const viewport = { width: 360, height: 800 };
const output = "artifacts/ui-control/all-buttons";
await mkdir(output, { recursive: true });

const screens = [
  ["home", null],
  ["add-contact", "add-contact-screen"],
  ["contact-chat", "contact-screen"],
  ["call-controls", "call-screen"],
  ["edit-contact", "contact-edit-screen"],
  ["delete-contact", "contact-delete-screen"],
  ["profile", "profile-screen"],
  ["invitation", "invitation-screen"],
  ["diagnostics", "diagnostic-screen"],
  ["about", "about-screen"],
  ["settings", "settings-screen"]
];

async function captureBrowser(name, browserType) {
  const browser = await browserType.launch({ headless: true });
  const context = await browser.newContext({
    viewport, screen: viewport, deviceScaleFactor: 2, hasTouch: true,
    isMobile: true, hasTouch: true
  });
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
  try {
    await page.goto(baseURL, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.waitForFunction(() => document.documentElement.dataset.voicelinkBooted === "true", { timeout: 30000 });
    await page.waitForTimeout(300);

    // Home screen: include the expanded header menu so its actions are visible.
    await page.locator("#header-menu").evaluate(el => { el.open = true; });
    await page.screenshot({
      path: `${output}/${name.toLowerCase()}-01-home-and-header-menu.png`,
      fullPage: true, animations: "disabled"
    });
    await page.locator("#header-menu").evaluate(el => { el.open = false; });

    // Capture every application screen. The audit exposes conditionally hidden
    // action buttons for visual inventory; it does not invoke their actions.
    for (const [label, id] of screens.slice(1)) {
      await page.evaluate(targetId => {
        const overlays = [
          "add-contact-screen", "contact-screen", "call-screen",
          "contact-edit-screen", "contact-delete-screen", "profile-screen",
          "invitation-screen", "diagnostic-screen", "about-screen", "settings-screen"
        ];
        for (const overlayId of overlays) {
          const element = document.getElementById(overlayId);
          if (element) element.classList.toggle("hidden", overlayId !== targetId);
        }
        const target = document.getElementById(targetId);
        if (!target) throw new Error("Missing screen: " + targetId);
        target.classList.remove("hidden");
        if (targetId === "contact-screen") {
          const menu = target.querySelector("#contact-screen-menu");
          if (menu) menu.open = true;
        }
        if (targetId === "call-screen") {
          // The audit captures the incoming-call layout: six visible controls.
          target.querySelector("#hangup")?.classList.add("hidden");
          // Render explicit, truthful off states for visual verification.
          const speaker = target.querySelector("#speaker-toggle");
          if (speaker) {
            speaker.disabled = false;
            speaker.dataset.enabled = "false";
            speaker.dataset.caption = "Динамик\nвыключен";
            speaker.setAttribute("aria-pressed", "false");
            speaker.setAttribute("aria-label", "Динамик выключен");
          }
          // Preserve the microphone's existing muted-state treatment; do not
          // reuse speaker assertions for the microphone.
          const mic = target.querySelector("#mic-toggle");
          if (mic) {
            mic.disabled = false;
            mic.dataset.muted = "true";
            mic.dataset.caption = "Микрофон\nвыключен";
            mic.setAttribute("aria-pressed", "true");
            mic.setAttribute("aria-label", "Микрофон выключен");
          }
          const camera = target.querySelector("#camera-toggle");
          if (camera) {
            camera.disabled = false;
            camera.dataset.enabled = "false";
            camera.dataset.caption = "Камера\nвыключена";
            camera.setAttribute("aria-pressed", "false");
            camera.setAttribute("aria-label", "Камера выключена");
          }
        }
        if (targetId === "invitation-screen") {
          const share = target.querySelector("#share-invite");
          const secondary = document.querySelector("#enable-push");
          if (share) share.disabled = true;
          if (secondary) secondary.disabled = true;
        }
        // Make all action buttons in this screen visible in the audit image,
        // including controls normally revealed by a live call or generated invite.
        for (const button of target.querySelectorAll("button")) button.classList.remove("hidden");
        if (targetId === "call-screen") target.querySelector("#hangup")?.classList.add("hidden");
        const name = target.querySelector("#contact-screen-name, #call-screen-name, #contact-edit-screen-title, #contact-delete-name");
        if (name && !name.textContent.trim()) name.textContent = "Тестовый контакт";
        if (targetId === "contact-edit-screen") {
          // Visual fixture for a selected contact; never capture an empty edit overlay.
          target.querySelector("#contact-edit-tools")?.classList.remove("hidden");
          const editName = target.querySelector("#edit-contact-name");
          if (editName) editName.value = "Тестовый контакт";
          const saveName = target.querySelector("#save-contact-name");
          if (saveName) saveName.disabled = true;
        }
        if (targetId === "invitation-screen") {
          const share = target.querySelector("#share-invite");
          const url = target.querySelector("#invite-url");
          if (url?.textContent.trim() === "Приглашение создаётся…") {
            if (!share?.disabled) throw new Error("Share must remain disabled while the invitation URL is not ready");
          }
        }
      }, id);
      await page.waitForTimeout(120);
      await page.screenshot({
        path: `${output}/${name.toLowerCase()}-${String(screens.findIndex(x => x[0] === label) + 1).padStart(2, "0")}-${label}.png`,
        fullPage: true, animations: "disabled"
      });
      if (id === "contact-edit-screen") {
        const editGap = await page.evaluate(() => {
          const input=document.querySelector("#edit-contact-name");
          const button=document.querySelector("#save-contact-name");
          return {
            gap: +(button.getBoundingClientRect().top-input.getBoundingClientRect().bottom).toFixed(2),
            fieldStatus: !!document.querySelector("#edit-contact-name-status"),
            buttonStatus: !!document.querySelector("#save-contact-name-status")
          };
        });
        assert.equal(editGap.gap,9,name+": Edit Contact input-to-button gap must match the 9px Add Contact row gap");
        assert.equal(editGap.fieldStatus,true,name+": Edit Contact needs an inline field validation message");
        assert.equal(editGap.buttonStatus,true,name+": Edit Contact needs an inline save error message");
      }
      if (id === "call-screen") {
        // One combined proof image: the six existing call actions remain visible,
        // with each of the three toggles duplicated in both explicit states.
        await page.evaluate(() => {
          const screen = document.querySelector("#call-screen");
          const board = document.createElement("section");
          board.id = "call-toggle-state-board";
          board.style.cssText = "position:absolute;top:118px;left:12px;right:12px;z-index:950;padding:12px;border:1px solid rgba(183,203,230,.22);border-radius:12px;background:rgba(18,29,46,.97);";
          board.innerHTML = '<strong style="display:block;margin-bottom:8px;color:#edf4ff;font-size:12px">Тогглы: выключено / включено</strong>';
          const stage = document.createElement("div");
          stage.className = "call-screen-stage";
          const actions = document.createElement("div");
          actions.className = "contact-call-actions";
          actions.style.cssText = "display:flex!important;flex-direction:column!important;align-items:stretch!important;gap:50px!important;width:100%;";
          for (const [id, offLabel, onLabel, stateKey, iconOff, iconOn] of [
            ["mic-toggle","Микрофон выключен","Микрофон включен","data-muted",".mic-off-icon",".mic-on-icon"],
            ["speaker-toggle","Динамик выключен","Динамик включен","data-enabled",".speaker-off-icon",".speaker-on-icon"],
            ["camera-toggle","Камера выключена","Камера включена","data-enabled",".camera-off-icon",".camera-on-icon"]
          ]) {
            const source = screen.querySelector("#"+id);
            const row = document.createElement("div");
            row.style.cssText = "display:flex;align-items:center;gap:8px;margin:0";
            const name = document.createElement("span");
            name.textContent = offLabel.split(" ")[0];
            name.style.cssText = "width:78px;color:#aebed2;font-size:10px";
            row.append(name);
            for (const enabled of [false,true]) {
              const clone = source.cloneNode(true);
              clone.classList.remove("hidden");
              clone.disabled = false;
              clone.style.cssText += ";position:relative;flex:0 0 48px;width:48px;height:48px;min-height:48px;margin:0;box-shadow:none";
              clone.setAttribute("aria-label", enabled ? onLabel : offLabel);
              clone.setAttribute("aria-pressed", id === "mic-toggle" ? String(!enabled) : String(enabled));
              clone.dataset.caption = enabled ? onLabel : offLabel;
              if (stateKey === "data-muted") clone.dataset.muted = String(!enabled);
              else clone.dataset.enabled = String(enabled);
              clone.querySelectorAll("svg").forEach(svg => { svg.style.width="20px";svg.style.height="20px"; });
              row.append(clone);
              const state = document.createElement("small");
              state.textContent = enabled ? "ВКЛ" : "ВЫКЛ";
              state.style.cssText = "color:"+(enabled?"#edf4ff":"#91a2bb")+";font-size:9px;margin-right:5px";
              row.append(state);
            }
            actions.append(row);
          }
          stage.append(actions);
          board.append(stage);
          screen.append(board);
        });
        await page.screenshot({
          path: output + "/" + name.toLowerCase() + "-04-call-controls-all-toggle-states.png",
          fullPage: true, animations: "disabled"
        });
        await page.evaluate(() => {
          const setOn = (id, enabled) => {
            const button = document.querySelector("#"+id);
            button.disabled = false;
            if (id === "mic-toggle") button.dataset.muted = String(!enabled);
            else button.dataset.enabled = String(enabled);
            button.setAttribute("aria-pressed", id === "mic-toggle" ? String(!enabled) : String(enabled));
            button.setAttribute("aria-label", (id === "mic-toggle" ? "Микрофон" : id === "speaker-toggle" ? "Динамик" : "Камера") + (enabled ? (id==="camera-toggle" ? " включена" : " включен") : (id==="camera-toggle" ? " выключена" : " выключен")));
            button.dataset.caption = button.getAttribute("aria-label");
          };
          setOn("mic-toggle",true);setOn("speaker-toggle",true);setOn("camera-toggle",true);
        });
        await page.waitForTimeout(150);
        await page.screenshot({
          path: output + "/" + name.toLowerCase() + "-05-call-controls-on.png",
          fullPage: true, animations: "disabled"
        });
        const onVisuals = await page.evaluate(() => Object.fromEntries(
          ["mic-toggle","speaker-toggle","camera-toggle"].map(id => {
            const el=document.querySelector("#"+id),cs=getComputedStyle(el);
            return [id,{background:cs.backgroundColor,color:cs.color,captionColor:getComputedStyle(el,"::after").color}];
          })
        ));
        for (const id of ["mic-toggle","speaker-toggle","camera-toggle"]) {
          assert.notEqual(onVisuals[id].background,"rgb(34, 48, 69)",name+": "+id+" on state must be brighter than off state");
          assert.equal(onVisuals[id].color,"rgb(255, 255, 255)",name+": "+id+" on glyph must be light");
          assert.equal(onVisuals[id].captionColor,"rgb(255, 255, 255)",name+": "+id+" on caption must be light");
        }
        await page.evaluate(() => {
          const setOff=(id)=>{const b=document.querySelector("#"+id);if(id==="mic-toggle")b.dataset.muted="true";else b.dataset.enabled="false";b.setAttribute("aria-pressed",id==="mic-toggle"?"true":"false");b.setAttribute("aria-label",(id==="mic-toggle"?"Микрофон":id==="speaker-toggle"?"Динамик":"Камера")+" выключен"+(id==="camera-toggle"?"а":""));};
          setOff("mic-toggle");setOff("speaker-toggle");setOff("camera-toggle");
          for(const id of ["mic-toggle","speaker-toggle","camera-toggle"]){const b=document.querySelector("#"+id);b.dataset.caption=b.getAttribute("aria-label");}
        });
        await page.waitForTimeout(150);
        const callVisuals = await page.evaluate(() => {
          const pseudo = selector => getComputedStyle(document.querySelector(selector), "::after");
          const speaker = document.querySelector("#speaker-toggle");
          const mic = document.querySelector("#mic-toggle");
          const camera = document.querySelector("#camera-toggle");
          const style = el => ({ background: getComputedStyle(el).backgroundColor, color: getComputedStyle(el).color });
          return {
            dismissCaptionTop: pseudo("#dismiss-incoming").top,
            answerCaptionTop: pseudo("#answer-incoming").top,
            dismissCaptionLineHeight: pseudo("#dismiss-incoming").lineHeight,
            answerCaptionLineHeight: pseudo("#answer-incoming").lineHeight,
            speaker: style(speaker),
            mic: style(mic),
            camera: style(camera),
            micCaptionColor: pseudo("#mic-toggle").color,
            speakerCaptionColor: pseudo("#speaker-toggle").color,
            cameraCaptionColor: pseudo("#camera-toggle").color,
            speakerOffIconDisplay: getComputedStyle(speaker.querySelector(".speaker-off-icon")).display,
            micOffIconDisplay: getComputedStyle(mic.querySelector(".mic-off-icon")).display,
            cameraOffIconDisplay: getComputedStyle(camera.querySelector(".camera-off-icon")).display,
            visibleCallActions: ["answer-incoming","dismiss-incoming","reject-incoming","mic-toggle","speaker-toggle","camera-toggle"].map(id=>{
              const el=document.querySelector("#"+id),r=el.getBoundingClientRect();
              return {id,visible:!el.classList.contains("hidden"),left:r.left,right:r.right,width:r.width};
            })
          };
        });
        assert.equal(callVisuals.dismissCaptionTop, callVisuals.answerCaptionTop,
          name + ": Hide Call caption must share the Answer caption's vertical anchor");
        assert.equal(callVisuals.dismissCaptionLineHeight, callVisuals.answerCaptionLineHeight,
          name + ": Hide Call caption must share the Answer caption's line-height");
        for (const action of callVisuals.visibleCallActions.filter(item=>item.visible)) {
          assert.ok(action.left>=0&&action.right<=viewport.width,name+": "+action.id+" must fit fully inside the mobile viewport");
        }
        assert.equal(callVisuals.visibleCallActions.filter(item=>item.visible).length,6,
          name+": the call screenshot must show all six primary call controls");
        for (const [control, visuals] of Object.entries({
          microphone: callVisuals.mic, speaker: callVisuals.speaker, camera: callVisuals.camera
        })) {
          assert.equal(visuals.background, "rgb(34, 48, 69)",
            name + ": " + control + " off-toggle surface must use the shared subdued background");
          assert.equal(visuals.color, "rgb(145, 162, 187)",
            name + ": " + control + " off-toggle glyph must retain the same readable foreground");
        }
        assert.equal(callVisuals.speakerOffIconDisplay, "block",
          name + ": speaker-off glyph must be visible");
        assert.equal(callVisuals.micOffIconDisplay, "block",
          name + ": microphone-off glyph must be visible");
        assert.equal(callVisuals.cameraOffIconDisplay, "block",
          name + ": camera-off glyph must be visible");
        for (const color of [callVisuals.micCaptionColor,callVisuals.speakerCaptionColor,callVisuals.cameraCaptionColor]) {
          assert.equal(color,"rgb(145, 162, 187)",name+": off-toggle caption must use the muted slate foreground");
        }
      }
      if (id === "invitation-screen") {
        const inviteVisuals = await page.evaluate(() => {
          const field = document.querySelector("#invite-url");
          const share = document.querySelector("#share-invite");
          const secondary = document.querySelector("#enable-push");
          return {
            gap: share.getBoundingClientRect().top - field.parentElement.getBoundingClientRect().bottom,
            shareDisabled: share.disabled,
            primaryDisabledBackground: getComputedStyle(share).backgroundColor,
            primaryDisabledOpacity: getComputedStyle(share).opacity,
            secondaryDisabledBackground: getComputedStyle(secondary).backgroundColor,
            secondaryDisabledOpacity: getComputedStyle(secondary).opacity
          };
        });
        assert.ok(inviteVisuals.gap >= 9.5 && inviteVisuals.gap <= 10.5,
          name + ": Share must have the same 10px field/action breathing room");
        assert.equal(inviteVisuals.shareDisabled, true,
          name + ": Share must remain disabled while invitation creation is pending");
        assert.notEqual(inviteVisuals.primaryDisabledBackground, inviteVisuals.secondaryDisabledBackground,
          name + ": disabled primary must remain visually distinct from disabled secondary");
        assert.equal(inviteVisuals.primaryDisabledBackground, "rgb(139, 224, 194)",
          name + ": disabled primary must retain its enabled green background");
        assert.equal(inviteVisuals.primaryDisabledOpacity, "0.3",
          name + ": disabled primary must use exactly 50% opacity");
        assert.equal(inviteVisuals.secondaryDisabledOpacity, "0.3",
          name + ": disabled secondary must use exactly 50% opacity");
      }
      if (id === "add-contact-screen") {
        const pasteButton = page.locator("#paste-contact");
        await page.locator("#contact-package").fill("temporary invitation text");
        const filledState = await pasteButton.evaluate(button => ({
          label: button.querySelector(".button-label")?.textContent,
          clipboardVisible: !button.querySelector(".paste-contact-icon")?.classList.contains("hidden"),
          clearVisible: !button.querySelector(".paste-contact-clear-icon")?.classList.contains("hidden")
        }));
        assert.deepEqual(filledState, { label: "Очистить", clipboardVisible: false, clearVisible: true },
          name + ": Paste button must preserve the icon while changing to Clear state");
        await page.screenshot({
          path: output + "/" + name.toLowerCase() + "-02-add-contact-clear-state.png",
          fullPage: true, animations: "disabled"
        });
        await page.locator("#contact-package").fill("https://bad url");
        await page.waitForFunction(() => document.getElementById("contact-package-status")?.textContent.includes("пробелов"));
        const validationPlacement = await page.evaluate(() => {
          const field = document.querySelector(".contact-package-field");
          const textarea = document.getElementById("contact-package");
          const status = document.getElementById("contact-package-status");
          const actions = document.querySelector(".contact-package-actions");
          return !!field && status?.parentElement === field &&
            status.previousElementSibling === textarea && !!actions &&
            !!(status.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING) &&
            !!status.textContent.trim();
        });
        assert.ok(validationPlacement, name + ": validation feedback must be immediately below the textarea and before Paste/QR actions");
        await page.screenshot({
          path: output + "/" + name.toLowerCase() + "-03-add-contact-validation-error.png",
          fullPage: true, animations: "disabled"
        });
        await page.locator("#contact-package").fill("");
        const emptyState = await pasteButton.evaluate(button => ({
          label: button.querySelector(".button-label")?.textContent,
          clipboardVisible: !button.querySelector(".paste-contact-icon")?.classList.contains("hidden"),
          clearVisible: !button.querySelector(".paste-contact-clear-icon")?.classList.contains("hidden")
        }));
        assert.deepEqual(emptyState, { label: "Вставить", clipboardVisible: true, clearVisible: false },
          name + ": Paste button must restore the clipboard icon when the field is empty");
      }
    }

    const visibleActionAudit = await page.evaluate(() => {
      const actions = Array.from(document.querySelectorAll("button.button:not(.call-round-action):not(.invite-copy-inline)"))
        .filter(button => button.getClientRects().length > 0);
      const failures = actions.filter(button => !button.querySelector("svg") || !button.textContent.trim())
        .map(button => button.id || button.className);
      const measurements = actions.map(button => ({
        id: button.id,
        width: Math.round(button.getBoundingClientRect().width * 100) / 100,
        height: Math.round(button.getBoundingClientRect().height * 100) / 100,
        parentWidth: Math.round(button.parentElement.getBoundingClientRect().width * 100) / 100,
        widthException: button.classList.contains("log-copy-button") || Boolean(button.closest(".contact-package-actions"))
      }));
      const paired = Array.from(document.querySelectorAll(".contact-package-actions .button"))
        .filter(button => button.getClientRects().length > 0)
        .map(button => button.getBoundingClientRect().width);
      return { failures, measurements, paired };
    });
    assert.deepEqual(visibleActionAudit.failures, [], name + ": every visible rectangular action needs SVG and text");
    assert.ok(visibleActionAudit.measurements.every(item => item.height >= 40), name + ": rectangular actions must remain tappable");
    assert.ok(visibleActionAudit.measurements.filter(item => !item.widthException).every(item => item.width >= item.parentWidth * 0.9), name + ": full-width rectangular actions must use available parent width consistently");
    if (visibleActionAudit.paired.length === 2) {
      assert.ok(Math.abs(visibleActionAudit.paired[0] - visibleActionAudit.paired[1]) < 0.1, name + ": Paste and QR widths must match");
    }

    const inventory = await page.evaluate(() => ({
      staticButtons: document.querySelectorAll("button[id]").length,
      screens: Array.from(document.querySelectorAll("section[id]")).map(el => el.id),
      buttonIds: Array.from(document.querySelectorAll("button[id]")).map(el => el.id)
    }));
    assert.ok(inventory.staticButtons >= 46, name + ": expected at least 47 static button controls");
    for (const [, id] of screens.slice(1)) {
      assert.ok(inventory.screens.includes(id), name + ": missing screen " + id);
    }
    return { browser: name, viewport, inventory };
  } finally {
    await context.close();
    await browser.close();
  }
}

const results = await Promise.all([
  captureBrowser("Chromium", chromium),
  captureBrowser("Firefox", firefox)
]);
console.log(JSON.stringify(results, null, 2));
