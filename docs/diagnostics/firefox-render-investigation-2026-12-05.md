# VoiceLink — Firefox / Render network investigation
Date: 2026-12-05

## Purpose
Investigate Firefox Android 15 / Firefox 161 failures when the browser requests the VoiceLink Render backend from a page served by that same Render origin.

Backend: https://signal-backend-9tai.onrender.com  
Repository: aiparticles-jpg/aiparticles-jpg.github.io  
Service: srv-dbn57hbm8hqs73a40b80

## Confirmed observations

### Test: fetch/XHR route comparison v2
Page: `/__diag-fetch?test=route-comparison-20261205-v2`  
Run: 2026-12-05 14:30:50 UTC  
Browser: Firefox 161 on Android 15.

- `fetch` and XHR both failed for `/health`, `/health-probe`, and `/health-probe-headers`.
- The failures were fast (about 4–9 ms); fetch raised NetworkError and XHR completed with status 0.
- A control fetch to the diagnostic page itself succeeded with HTTP 200.
- Render application logs contained the diagnostic page request, but no matching Firefox requests to the three failing paths. The visible health checks in that interval used User-Agent `Render/1.0`.
- Interpretation: those failed requests did not reach the Express application middleware. Available logs do not identify whether the rejection occurred in Firefox, the network path, or Render infrastructure.

### Test: plain / JSON comparison v3
Page: `/__diag-fetch?test=plain-json-20261205-v3`  
Run: 2026-12-05 14:33:29 UTC  
Important deployment timing: this run started just before the updated diagnostic-page deploy became LIVE. It therefore exercised the older page and is not evidence about the new plain/JSON cases.

### Test: plain / JSON comparison v4
Page: `/__diag-fetch?test=plain-json-20261205-v4`  
Run: 2026-12-05 14:34:04 UTC  
Browser: Firefox 161 on Android 15.

- `fetch` and XHR both succeeded with HTTP 200 for `/__diag-plain` (text/plain) and `/__diag-json` (application/json).
- Both APIs still failed for `/health`, `/health-probe`, and `/health-probe-headers`.
- The diagnostic page control request succeeded.
- Render logs showed ingress and HTTP 200 responses for the plain and JSON endpoints.
- No matching ingress records appeared for the failed health/probe requests.
- Interpretation: this is not a general fetch/XHR, HTTPS, origin, Express, plain-text, or JSON response failure. The failing behavior is associated with the existing health/probe URL paths or processing before Express. The evidence still does not isolate Firefox versus network/Render infrastructure.

## Current hypothesis to test
The path name may matter independently of the response. Compare a new alias path that returns the same JSON structure and headers as `/health` against `/health` itself, using both fetch and XHR.

## Next test: F5 — health path alias
New route: `/__diag-health-alias`  
Expected response: same status, cache policy, diagnostic headers, and JSON payload structure as `/health`, but a different URL path.

Interpretation:
- Alias succeeds, `/health` fails: evidence points toward path-specific handling of `/health` before Express.
- Both fail: path-name-only explanation is weakened; investigate response/route characteristics or infrastructure further.
- Both succeed: failure may be intermittent or state-dependent.

The test page must visibly identify itself as F5 with a distinct high-contrast colored banner. Verify the Render deploy is LIVE before asking the user to run it.

## Process rules
- Append each experiment's timestamp, exact URL/test ID, browser, observed results, and log correlation here before starting a materially new experiment.
- Never repeat a test already conclusively completed unless a changed condition is explicitly being tested.
- Give every new test a new visible test ID and a distinct page banner/color so stale cached pages or unfinished deploys are obvious.
- Wait for the exact commit's Render deploy to become LIVE before sharing the test URL.
- Keep diagnostic-only changes isolated; do not change VoiceLink messaging/calling behavior.

## Test F5: health path alias
Page: `/__diag-fetch?test=F5-health-path-alias-20261205`  
Run: 2026-12-05 14:37:52.963 UTC  
Browser: Firefox 161 on Android 15. Deploy commit: `9827a9b232ce82ceb66182712f88a069c6fef689`, Render deploy `dep-dca235cs728c738fqf6g` was LIVE before the run.

Results:
- `fetch` and XHR to `/__diag-health-alias` both returned HTTP 200.
- `fetch` to `/health` returned NetworkError; XHR returned error/status 0.
- The alias response used the same JSON body shape and the same diagnostic headers as `/health`.
- Control request to `/__diag-fetch` returned HTTP 200.
- Alias ingress and response logs were present for both Firefox requests, including matching diagnostic IDs:
  - `diag_fetch_1796481472963_aa9df25f9994e8`
  - `diag_xhr_1796481473088_69468f76216ce`
- No Firefox ingress record for the failing `/health` calls was found. Render's periodic health checks continued to reach `/health` successfully with User-Agent `Render/1.0`; these are not the user's Firefox requests.
- Interpretation: URL-path-specific behavior is now the leading hypothesis. The alias proves the Express app can serve the same response contract. The failure appears before Express for the Firefox request to exact path `/health`. This still does not distinguish browser/network filtering from Render edge routing/filtering.

## UX improvement requested after F5
For the next diagnostic page revision:
- Add a visible `Скопировать результат` button.
- After the test completes, attempt automatic clipboard copy of the complete JSON result.
- Keep the manual copy button available as fallback, because browser clipboard permission may reject automatic copying after asynchronous network operations.
- Show clear status text for automatic-copy success or failure.

## F5.1 diagnostic page copy controls
Commit: `7f47a1e13e4462d19a9a36535f7db2d2d3d54e9f`.

- Added a visible `Скопировать результат` button.
- On test completion the page attempts to copy the full JSON automatically.
- If automatic clipboard access is denied, the page displays a clear fallback instruction; the manual button remains available.
- Updated the page banner to a distinct cyan F5.1 build marker so this revision is visually distinguishable from the previous pink F5 page.
- This changes diagnostic-page UX only; no VoiceLink call/message logic changed.

## Test F5.1: clipboard-enabled repeat of path alias test
Run: 2026-12-05 14:40:51.458 UTC  
Browser: Firefox 161 / Android 15.  
Page: `/__diag-fetch?test=F5.1-auto-copy-20261205`.

Browser results:
- `fetch` and XHR to `/__diag-health-alias`: HTTP 200.
- `fetch` to `/health`: NetworkError after 26 ms.
- XHR to `/health`: error/status 0 after 15 ms.
- Control request to `/__diag-fetch`: HTTP 200.

Render log correlation for 14:40:45–14:42:30 UTC:
- Both Firefox alias requests reached Express, with the exact diagnostic IDs from the browser output:
  - `diag_fetch_1796481651458_344dd04b7d55d8`
  - `diag_xhr_1796481651607_8db836a9c3b7d`
- Both alias requests have ingress and response records, HTTP 200.
- The page request with Firefox UA reached Express and returned HTTP 200.
- No Firefox request to `/health` appears in ingress/app logs. The `/health` records in that interval are Render/1.0 health checks, which return HTTP 200.
- Conclusion remains: failure is specific to the exact `/health` request path from Firefox and occurs before Express ingress. The evidence does not identify which upstream layer causes it.

## Next experiment F6: trailing-slash path variant
Test `/health/` with both fetch and XHR, alongside `/health` and the known-good alias. Express's default non-strict route matching should ordinarily allow a trailing slash to match the same `/health` handler, while the URL path presented upstream differs. This helps distinguish an exact-path special case from a broader route/response issue. No production route behavior should be changed; add only diagnostic-page test cases and logging if needed.

## F6 implementation: trailing-slash diagnostic
Commit: `75ffce62d9974fb0ab82219127aada2c6e816b40`.
- Added `/health/` to diagnostic ingress tracing only.
- Diagnostic page now tests alias, `/health/`, and `/health` with both fetch and XHR.
- Kept automatic and manual result copying.
- New amber banner: `F6 · TRAILING SLASH · AUTO COPY`.
- No production health handler or VoiceLink call/message behavior changed.
