# PQC WebAssembly experiment assets

These files are vendored for an isolated interoperability experiment only. They are not imported by the VoiceLink application runtime and do not participate in the active Pairwise protocol.

| Asset | Upstream project | Version | Upstream Git blob ID |
|---|---|---:|---|
| `mlkem-wasm-0.0.7.js` | https://github.com/dchest/mlkem-wasm | 0.0.7 | `ad7b1f852419517868c8f62d6b22fbf0441bd1e4` |
| `mldsa-wasm-0.0.4.js` | https://github.com/dchest/mldsa-wasm | 0.0.4 | `7d40417d77aa55470e59b5c27d67a4318b163cc6` |

Both upstream projects declare the MIT license. Their license texts are preserved next to the assets.

## Security and maturity

Both upstream READMEs label the packages as beta and explicitly warn that they contain cryptography. They are therefore experiment candidates, not approved production cryptographic dependencies. The ML-KEM package wraps mlkem-native; the ML-DSA package wraps mldsa-native. The browser modules are self-contained JavaScript ES modules with the WebAssembly module inlined; they do not require a separate runtime WASM fetch.

The libraries use internal CryptoKey-like objects that are not structured-clone compatible with native WebCrypto keys. The experiment therefore exercises documented raw-public and raw-seed import/export paths and never stores these objects in IndexedDB or transfers them to workers.

## Experiment

Open `/tests/pqc-wasm-interop.html` from a served VoiceLink origin and run the checks in a browser that supports native ML-KEM-768 and ML-DSA-87. The page checks same-implementation WASM round trips, native↔WASM interoperability in both directions, and rejection of a modified ML-DSA message. CI runs the cross-implementation matrix in Chromium and the WASM-only fallback self-tests in Firefox, where native ML-KEM/ML-DSA WebCrypto APIs are unavailable. It uses temporary in-memory keys only.

A browser without native post-quantum WebCrypto support can still execute the WASM self-tests, but cross-implementation checks are not applicable there. A passing experiment is not a production security approval and does not authorize ML-DSA-87 as a replacement for FN-DSA-1024.

## Provenance caveat

The recorded IDs are Git blob IDs of the exact upstream distribution files copied into this repository. Before production adoption, pin and record immutable upstream source commit IDs, verify licenses and dependency/source provenance, reproduce the build from reviewed source, compute SHA-256 artifact digests, and complete an independent cryptographic/side-channel review.
