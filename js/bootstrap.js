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
  if (reloadButton) reloadButton.hidden = title === "VoiceLink уже открыт" || title === "Приглашение передано";
  panel.hidden = false;
  document.documentElement.dataset.voicelinkBooted = "true";
}

async function startVoiceLink() {
  // SharedWorker + Web Locks provide the shared Inbox owner and per-contact call exclusion.
  // Without SharedWorker, the same runtime uses DedicatedWorker under the single-tab Web Lock.
  // Web Locks remain required so two dedicated runtimes cannot own the same local Inbox.
  const search = new URLSearchParams(location.search);
  const testMultiTab = search.get("vl-inbox-test-multi-tab") === "1";
  const forceDedicated = search.get("worker") === "dedicated";
  const sharedMultiTabSupported = !forceDedicated && typeof SharedWorker === "function" && !!navigator.locks?.request;
  if (testMultiTab || sharedMultiTabSupported) {
    try {
      await import("./app.js?v=527");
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
          const invitation = new URLSearchParams(location.hash.slice(1)).has("invitation");
          if (invitation) {
            try {
              localStorage.setItem("vl.pendingExternalInvitation.v1", JSON.stringify({
                url: location.href,
                token: Date.now() + ":" + Math.random()
              }));
              showStartupMessage(
                "Приглашение передано",
                "Ссылка-приглашение передана в уже открытую вкладку VoiceLink. Вернитесь в неё, чтобы продолжить."
              );
              return;
            } catch (error) {
              showStartupMessage(
                "VoiceLink уже открыт",
                "Не удалось передать приглашение в существующую вкладку. Вернитесь в VoiceLink и вставьте ссылку вручную.",
                error?.message || String(error)
              );
              return;
            }
          }
          showStartupMessage(
            "VoiceLink уже открыт",
            "Приложение VoiceLink уже открыто в другой вкладке браузера. Переключитесь на существующую вкладку, чтобы продолжить."
          );
          return;
        }

        await import("./app.js?v=527");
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
