# Firefox Android: notification click / window focus investigation

Date: 2026-11-30

## Verified behavior

- Chrome on Android works in the user's tests: tapping a VoiceLink push notification opens the browser and opens or focuses the correct VoiceLink tab.
- Firefox Android 15 (Firefox 161 / Gecko 161 in the supplied diagnostics) does not reliably bring an existing VoiceLink tab to the foreground after a notification click.
- When no VoiceLink tab exists, Firefox shows the notification but does not open the app after the click.
- The production VoiceLink Service Worker journal recorded `clientsFound: 0`, followed by `clients.openWindow()` rejecting with `TypeError: Unable to open window`.
- A separate isolated test was created at https://aiparticles-jpg.github.io/notification-openwindow-test/. Its Service Worker calls `clients.openWindow()` directly from `notificationclick`, without first calling `clients.matchAll()`, awaiting diagnostics, accessing Supabase, or running VoiceLink application code.
- The isolated test reproduced the same rejection three times (2026-11-30):
  - 2026-11-30T09:39:17.629Z
  - 2026-11-30T09:40:08.236Z
  - 2026-11-30T09:42:22.842Z
  Each result was `TypeError: Unable to open window`.

## Conclusion (scope)

The failure is reproducible independently of VoiceLink's application code and its Supabase/Realtime flow. The evidence localizes the no-existing-window failure to Firefox's handling of `Clients.openWindow()` in this environment. It does not yet establish the precise Firefox defect or prove that all Firefox Android versions are affected.

The existing-window focus issue is related but distinct: `WindowClient.focus()` can resolve while the returned client remains hidden and unfocused.

## Decisions

- Do not change the working Chrome notification-click behavior.
- Do not change Supabase, Realtime, inbox delivery, or call signaling to address this browser-window issue.
- Do not add polling or frequent PostgreSQL recovery reads as a workaround.
- Keep the isolated test as a minimal reproduction.
- Investigate a Firefox-specific workaround separately; do not modify production behavior until a workaround is demonstrated.
- Treat this as a Firefox Android compatibility issue under investigation, not as a conclusively identified Mozilla bug.

## Test page

https://aiparticles-jpg.github.io/notification-openwindow-test/

The test uses its own nested Service Worker scope and its own IndexedDB journal. Its results are not shown in the main VoiceLink diagnostic log.


## 2026-12-11 follow-up: SharedWorker recovery and Firefox focus

A separate application-level recovery defect was found while continuing the Firefox notification investigation:

- The app's `VL_NOTIFICATION_CLICKED` handler called the legacy `scheduleSupabaseInboxRecovery()` function.
- That scheduler intentionally returns immediately when the SharedWorker Inbox transport is active, so a notification click could be received by the page without actually asking the SharedWorker to replay quarantined Inbox rows.
- A new two-user Supabase E2E delivered the same `VL_NOTIFICATION_CLICKED` message used by the production Service Worker and initially failed because no SharedWorker recovery request was sent.
- The handler now calls `requestSupabaseInboxRecovery("notificationclick: " + notificationEvent)`, which sends `RECOVER` to the active SharedWorker. The E2E now passes the quarantine → notification-click → replay/clear → incoming-call → bidirectional WebRTC audio flow.
- This change improves message/call state recovery when Firefox leaves the VoiceLink tab hidden. It does **not** make Firefox foreground or focus that tab.

Firefox Android's tab-focus behavior remains a browser-level limitation. Mozilla Bugzilla [2030040](https://bugzilla.mozilla.org/show_bug.cgi?id=2030040) tracks the matching symptom: tapping a web notification opens Firefox but does not focus the relevant tab. The issue page currently shows status NEW. In our isolated test, `Clients.openWindow()` rejected with `TypeError: Unable to open window`; `WindowClient.focus()` could resolve without making the tab visible/focused, and a delayed focus attempt rejected with `InvalidAccessError`. The Android `intent://` experiment did not work either.

Do not claim that the Firefox foregrounding problem is fixed by the application change. Keep the working Chrome path unchanged and avoid production workarounds that have not been demonstrated on the user's Firefox Android device.
