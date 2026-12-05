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


## Test F6: trailing-slash path variant
Run: 2026-12-05 14:42:43.465 UTC  
Browser: Firefox 161 / Android 15.  
Page: `/__diag-fetch?test=F6-trailing-slash-20261205`; full URL: `https://signal-backend-9tai.onrender.com/__diag-fetch?test=F6-trailing-slash-20261205&utm_source=chatgpt.com`.  
Deploy commit: `75ffce62d9974fb0ab82219127aada2c6e816b40`.

Browser results:
- `fetch` and XHR to `/__diag-health-alias`: HTTP 200 (112 ms / 104 ms).
- `fetch` to `/health/`: NetworkError after 9 ms.
- XHR to `/health/`: error/status 0 after 8 ms.
- `fetch` to `/health`: NetworkError after 8 ms.
- XHR to `/health`: error/status 0 after 9 ms.
- Control fetch to `/__diag-fetch`: HTTP 200 (126 ms).
- Firefox diagnostic IDs:
  - Alias fetch: `diag_fetch_1796481763465_887523a9a950c`
  - Alias XHR: `diag_xhr_1796481763578_4215c6ef2b4b08`
  - Control page: `diag_fetch_1796481763716_1ec0e3e0adf818`

Render log correlation, queried for 14:42:35–14:45:00 UTC:
- Both alias requests have matching Firefox 161 ingress, handler, ingress-response, and alias-response records; both returned HTTP 200.
- The control diagnostic page request has Firefox UA and HTTP 200.
- No matching Firefox ingress records were found for either `/health/` or `/health` in the run window. The `/health` ingress records present in that interval are Render periodic health checks with User-Agent `Render/1.0`, returning HTTP 200; they are not the user's Firefox requests.
- Therefore both slash and non-slash health paths fail before Express ingress in this run, while the alias succeeds. This weakens the hypothesis of a problem limited to the exact literal path `/health`; the behavior appears to affect both `/health` and `/health/` paths. It still does not identify whether the rejecting layer is Firefox, the network path, or Render infrastructure.
- A macOS Chrome 137 request to the alias was also visible in logs and succeeded, but it was not a controlled comparison of the health paths and should not be treated as one.

Next diagnostic direction: test an independently named path that is not under the `/health` prefix but preserves the exact same response behavior, and consider a controlled Firefox-vs-Chrome comparison against both paths. Do not change production health or VoiceLink behavior based on this evidence alone.


## F6 interpretation and next direction
The trailing-slash variant failed in the same way as the original path. Both `/health/` and `/health` failed through fetch and XHR, while the existing alias succeeded. Render ingress logs contained the alias requests but no Firefox ingress for either health path. This weakens the exact-literal-`/health` hypothesis and motivates testing an unrelated path name with the same response contract.

## F7 implementation: neutral path name
Commit: `2f3feb802b3d18bf6b76d53421ba6ae2bca36ea4`.
- Added diagnostic-only GET route `/__diag-status`.
- It returns the same status, JSON structure, cache policy, and diagnostic headers as `/health`, under an unrelated path name.
- Added ingress tracing for `/__diag-status`.
- Updated the diagnostic page to compare `/__diag-status`, the known-good `/__diag-health-alias`, and `/health` using both fetch and XHR.
- New high-contrast lime banner: `F7 · NEUTRAL PATH NAME · AUTO COPY · BUILD 2026-12-05`.
- Automatic and manual result copying remain enabled.
- No production `/health` handler or VoiceLink call/message behavior was changed.

## Next test: F7 — neutral path name
Page: `/__diag-fetch?test=F7-neutral-path-name-20261205`.
Full URL: `https://signal-backend-9tai.onrender.com/__diag-fetch?test=F7-neutral-path-name-20261205`.
Browser: Firefox 161 / Android 15.
Compare fetch and XHR results for:
- `/__diag-status` — unrelated path, health-equivalent response.
- `/__diag-health-alias` — already-known working control.
- `/health` — original failing path.

Interpretation:
- Neutral path succeeds and `/health` fails: strongly implicates path-specific handling of the health URL family before Express.
- Neutral path and alias both fail: investigate intermittent/network/browser factors; the alias control should normally succeed.
- Neutral path fails but alias succeeds: compare route registration/handler details and request logs; path name or route-specific handling remains implicated.
- Any failed request with an Express ingress record shifts investigation to application/response handling.

After the user runs F7, correlate exact diagnostic IDs and timestamp against Render app/request logs. Record the result here before selecting another test.


## Test F7: neutral path name
Run: 2026-12-05 14:46:02.786 UTC  
Browser: Firefox 161 / Android 15.  
Page: `/__diag-fetch?test=F7-neutral-path-name-20261205`.  
Deploy commit: `2f3feb802b3d18bf6b76d53421ba6ae2bca36ea4`.

Browser results:
- `fetch` and XHR to neutral `/__diag-status`: HTTP 200 (132 ms / 135 ms).
- `fetch` and XHR to known-good `/__diag-health-alias`: HTTP 200 (138 ms / 136 ms).
- `fetch /health`: NetworkError after 21 ms.
- `XHR /health`: error/status 0 after 21 ms.
- Control fetch to `/__diag-fetch`: HTTP 200 (134 ms).
- Diagnostic IDs:
  - Neutral fetch: `diag_fetch_1796481962786_260f85ea3d53`
  - Neutral XHR: `diag_xhr_1796481962919_e239e95e6f3778`
  - Alias fetch: `diag_fetch_1796481963055_bf420d69ee1f9`
  - Alias XHR: `diag_xhr_1796481963193_ab30e5c757f6d8`
  - Control page: `diag_fetch_1796481963374_a567343eed58c8`

Render app-log correlation for 14:45:55–14:48:30 UTC:
- Both neutral-path Firefox requests have matching `diagnostic_ingress`, route-handler, and response logs; HTTP 200.
- Both alias Firefox requests have matching ingress and alias-response logs; HTTP 200.
- Diagnostic page request from Firefox reached Express and returned HTTP 200.
- No Firefox ingress records were found for the failed `/health` fetch or XHR requests. The `/health` records in this interval are periodic Render health checks with User-Agent `Render/1.0`, and they returned HTTP 200.
- The Render log query also shows the deployment becoming live at approximately 14:46:00.985 UTC; the user's F7 run began at 14:46:02.786 UTC, after the new instance had started and the page was served from it.
- A macOS Chrome 137 request to `/__diag-status` is also present, but this was not a controlled Chrome request to `/health`; do not infer Chrome's behavior for that path from it.

Conclusion:
- F7 confirms that Firefox can fetch the same JSON response contract and headers from a path that does not contain `health`.
- Combined with F5/F5.1/F6, the evidence strongly associates the failure with the `/health` URL family, before Express ingress.
- This does not yet prove that Firefox itself blocks the path, nor identify a Render edge rule. The missing Firefox ingress is compatible with a browser-side block or rejection elsewhere before Express.
- Keep the production `/health` endpoint and VoiceLink call/message behavior unchanged until a controlled browser/path comparison identifies the responsible layer.


## F8 implementation: consolidated diagnostic matrix
Commit: `af1a7d3863debf71d3f5d0eeee9c1de17fddb1f7`.
- Replaced the narrow F7 page with one consolidated F8 matrix; new orange/red banner: `F8 · BATCH URL / METHOD / API MATRIX · BUILD 2026-12-05`.
- GET tested using both fetch and XHR: `/__diag-status`, `/__diag-health-alias`, `/health`, `/HEALTH`, `/Health`, `/%68ealth`, `/he%61lth`, `/health?probe=1`, `/healthz`, `/health-check`, `/api/health`.
- HEAD tested with fetch and XHR against `/health` and `/__diag-status`.
- Hidden same-origin iframe navigation tested for `/health` and `/__diag-status`.
- Added diagnostic-only routes for `/healthz`, `/health-check`, and `/api/health`, with the same JSON contract and headers as `/health`. Production `/health` handler is unchanged.
- Expanded ingress tracing to record `req.path`, raw `req.originalUrl`, method, and User-Agent for health-like and diagnostic paths.
- Automatic and manual JSON copy remain enabled. No VoiceLink call/message behavior changed.

## F8 rationale
This single batch tests case sensitivity/path normalization, percent-encoded path handling, query-string handling, health-keyword/prefix behavior, GET vs HEAD, and fetch/XHR vs same-origin document navigation. Correlate unique `vl_diag` IDs and exact raw URLs with Express ingress and Render request logs before drawing conclusions.

Page: `https://signal-backend-9tai.onrender.com/__diag-fetch?test=F8-batch-matrix-20261205`.
Wait for the orange/red F8 banner before running. This is a diagnostic-only batch of local GET/HEAD requests; it does not call external services or modify production call/message flows.


F8 follow-up instrumentation commit: `f36a404e2e23a3f3eb2b3ab83096e01d81cb487f`. Ingress tracing also records any request carrying the unique `vl_diag` query parameter, ensuring percent-encoded path variants are logged even if Express's decoded `req.path` does not match the health-path pattern.
