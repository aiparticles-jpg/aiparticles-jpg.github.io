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
