async function readLatestReceivedPush() {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open("voicelink-push-events-v1", 1);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Push journal open failed"));
  });
  try {
    const events = await new Promise((resolve, reject) => {
      const request = db.transaction("events", "readonly").objectStore("events").getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error || new Error("Push journal read failed"));
    });
    const item = events.at(-1);
    if (!item) return null;
    let payload = item.payload;
    if (typeof payload === "string") {
      try { payload = JSON.parse(payload); } catch { return null; }
    }
    const candidates = [payload?.custom?.a, payload?.data, payload?.additionalData, payload?.notification?.data];
    for (let data of candidates) {
      if (typeof data === "string") {
        try { data = JSON.parse(data); } catch { continue; }
      }
      if (data && typeof data === "object" && data.call_id) {
        return { call_id: data.call_id, event: data.event || "unknown", receivedAt: item.receivedAt };
      }
    }
    return null;
  } finally { db.close(); }
}
async function initialize() {
  navigator.serviceWorker.addEventListener("message", event => {
    if (event.data?.type === "VL_PUSH_PREPARE_NOTIFICATION") {
      event.ports?.[0]?.postMessage({ suppress: true });
      return;
    }
    if (event.data?.type !== "VL_PUSH_RECEIVED") return;
    void readLatestReceivedPush().then(received => {
      if (!received) {
        setStatus("Service Worker сообщил о push, но запись payload в IndexedDB не найдена.");
        return;
      }
      setStatus("PUSH ПОЛУЧЕН Service Worker · " + received.event +
        " · call_id " + received.call_id + " · " +
        new Date(received.receivedAt).toLocaleTimeString() +
        ". Уведомление подавлено штатным callback этой тестовой вкладки.");
    }).catch(error => setStatus("Push получен Service Worker, но чтение журнала завершилось ошибкой: " + (error.message || String(error))));
  });
  try {
    identity = await getSupabaseIdentity();
    $("identity").textContent = "Анонимная сессия готова · UUID заканчивается на " + identity.user_id.slice(-8);
    $("device").textContent = "Push пока не готов. Нажмите «Разрешить push и зарегистрировать устройство».";
    const params = new URLSearchParams(location.search);
    const invite = params.get("invite");
    if (invite) $("invite-input").value = decodePackage(invite) && JSON.stringify(decodePackage(invite), null, 2);
    await renderContacts();
  } catch (error) {
    showError(error);
  }
}

$("enable-push").addEventListener("click", async () => {
  try {
    setStatus("Запрашиваю push-разрешение и регистрирую устройство…");
    await ensureDeviceRegistered(true);

    setStatus("Push-разрешение и серверная регистрация устройства подтверждены. Service Worker фиксирует каждый полученный push; тестовая вкладка подавляет уведомления штатным callback.");
  } catch (error) { showError(error); }
});

$("create-invite").addEventListener("click", async () => {
  try {
    setStatus("Проверяю устройство и создаю серверное приглашение…");
    await ensureDeviceRegistered(false);
    const displayName = $("display-name").value.trim();
    const pkg = await createPairwiseInvitation(supabase, displayName ? { display_name: displayName } : {});
    await createIssuedInvitation({
      id: pkg.invitation_id,
      secret: pkg.invitation_id,
      created_at: Date.now(),
      max_activations: 1,
      local_contact_name: displayName
    });
    const url = new URL("/pairwise-v1-test.html", location.origin);
    url.searchParams.set("invite", encodePackage(pkg));
    $("invite-result").replaceChildren();
    const link = document.createElement("a");
    link.href = url.href;
    link.textContent = url.href;
    link.target = "_blank";
    link.rel = "noopener";
    $("invite-result").append(link);
    const copy = document.createElement("button");
    copy.className = "secondary";
    copy.textContent = "Скопировать ссылку";
    copy.addEventListener("click", async () => {
      await navigator.clipboard.writeText(url.href);
      setStatus("Ссылка приглашения скопирована.");
    });
    $("invite-result").append(copy);
    setStatus("Приглашение создано на сервере. В ссылке нет UUID и Subscription ID.");
  } catch (error) { showError(error); }
});

$("redeem-invite").addEventListener("click", async () => {
  try {
    setStatus("Проверяю устройство и принимаю приглашение…");
    await ensureDeviceRegistered(false);
    const pkg = parseInviteInput($("invite-input").value);
    const redeemed = await redeemPairwiseInvitation(supabase, pkg);
    const displayName = typeof pkg === "object" ? pkg.display_name : undefined;
    await savePairwiseContact({
      contact_surrogate: redeemed.contact_surrogate,
      conversation_context: redeemed.conversation_context,
      display_name: displayName || "Pairwise contact",
      shared_secret: pkg.invitation_id,
      invitation_key_hash: redeemed.invitation_key_hash
    });
    setStatus("Приглашение принято. Выпускаю два направленных push-разрешения…");
    await issuePairwisePushPermissions(supabase, redeemed.contact_surrogate);
    await refreshPairwiseContacts();
    history.replaceState({}, "", location.pathname);
    setStatus("Приглашение принято; оба направления push-разрешений сохранены на сервере. Суррогат …" +
      redeemed.contact_surrogate.slice(-8) + ".");
  } catch (error) { showError(error); }
});

$("refresh-contacts").addEventListener("click", () => refreshPairwiseContacts().catch(showError));

initialize();
