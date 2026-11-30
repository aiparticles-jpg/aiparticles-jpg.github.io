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
