const CLEAN_INSTALL_MARKER = "voicelink-clean-install-pairwise-v2";

async function resetBrowserStorageOnce() {
  const reset = () => {
    let firstRun = false;
    try {
      firstRun = localStorage.getItem(CLEAN_INSTALL_MARKER) !== "done";
      if (firstRun) {
        localStorage.clear();
        localStorage.setItem(CLEAN_INSTALL_MARKER, "done");
      }
    } catch {}
    if (firstRun) {
      try { sessionStorage.clear(); } catch {}
      try {
        if (typeof caches !== "undefined") {
          caches.keys().then(keys => Promise.all(keys.map(key => caches.delete(key)))).catch(() => {});
        }
      } catch {}
    }
    try { indexedDB.deleteDatabase("voicelink-local"); } catch {}
  };

  // Serialize the one-time storage reset across tabs. Without this lock, two
  // tabs opened together can both observe a missing marker; the later clear()
  // can erase the Auth session created by the first tab during startup.
  if (navigator.locks?.request) {
    await navigator.locks.request("voicelink-clean-install-reset-v1", reset);
  } else {
    reset();
  }
}

const STARTUP_LOCK = "voicelink-app-instance-v1";

function showStartupMessage(title, message, details = "") {
  const panel = document.getElementById("vl-startup-failure");
  if (!panel) return;
  const heading = panel.querySelector("h1");
  const messageNode = document.getElementById("vl-startup-failure-message");
  const detailsNode = document.getElementById("vl-startup-failure-details");
  const reloadButton = panel.querySelector("button");
  if (heading) heading.textContent = title;
  if (messageNode) messageNode.textContent = message;
  if (detailsNode) {
    detailsNode.textContent = details;
    detailsNode.hidden = !details;
  }
  if (reloadButton) reloadButton.hidden = title === "VoiceLink уже открыт";
  panel.hidden = false;
  document.documentElement.dataset.voicelinkBooted = "true";
}

async function startVoiceLink() {\n  await resetBrowserStorageOnce();
  // SharedWorker + Web Locks provide the shared Inbox owner and per-contact call exclusion.
  // Browsers without both capabilities retain the safe single-tab fallback.
  const testMultiTab = new URLSearchParams(location.search).get("vl-inbox-test-multi-tab") === "1";
  const sharedMultiTabSupported = typeof SharedWorker === "function" && !!navigator.locks?.request;
  if (testMultiTab || sharedMultiTabSupported) {
    try {
      await import("./app.js?v=444");
    } catch (error) {
      showStartupMessage(
        "Не удалось запустить тестовую вкладку VoiceLink",
        "Во время запуска произошла ошибка.",
        error?.stack || error?.message || String(error)
      );
    }
    return;
  }

  if (!navigator.locks?.request) {
    showStartupMessage(
      "Не удалось запустить VoiceLink",
      "Этот браузер не поддерживает безопасную блокировку вкладок, необходимую для работы VoiceLink.",
      "Откройте приложение в актуальной версии Chrome или Firefox."
    );
    return;
  }

  try {
    await navigator.locks.request(
      STARTUP_LOCK,
      { mode: "exclusive", ifAvailable: true },
      async lock => {
        if (!lock) {
          showStartupMessage(
            "VoiceLink уже открыт",
            "Приложение VoiceLink уже открыто в другой вкладке браузера. Переключитесь на существующую вкладку, чтобы продолжить."
          );
          return;
        }

        await import("./app.js?v=444");
        await new Promise(resolve => window.addEventListener("pagehide", resolve, { once: true }));
      }
    );
  } catch (error) {
    showStartupMessage(
      "Не удалось запустить VoiceLink",
      "Во время запуска произошла ошибка.",
      error?.stack || error?.message || String(error)
    );
  }
}

startVoiceLink();
