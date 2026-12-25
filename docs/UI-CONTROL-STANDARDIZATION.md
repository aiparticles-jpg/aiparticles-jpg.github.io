# VoiceLink UI control standardization

Updated: 2026-12-26

## Goal

Keep the visual dimensions and typography of interactive controls consistent in Chromium and Firefox, especially on mobile, without redesigning the existing VoiceLink interface.

## Scope

This standard applies to native interactive controls used by the application: `button`, `input`, `select`, and `textarea`, including checkbox inputs. It does not attempt to standardize browser chrome, operating-system text scaling, or controls rendered by the browser outside the page.

## Rules

1. Use the loaded **DM Sans** family explicitly for all form controls. Do not rely on `system-ui` fallback selection for controls, because that can resolve to different platform fonts in Firefox and Chromium.
2. Keep the existing per-component font sizes, weights, and spacing as the design source of truth. The normalization layer must not globally replace those values or enlarge/shrink the interface.
3. Normalize font rendering inputs shared by controls: `font-family`, `font-kerning`, `font-synthesis`, and `letter-spacing`.
4. Preserve the existing explicit control sizing and box model (`box-sizing: border-box`), including the 42px minimum select height, existing input padding, button dimensions, and custom 18px checkbox.
5. Keep browser-native select and checkbox appearance disabled where VoiceLink already supplies its own visual treatment. Do not apply the custom checkbox treatment to radio buttons or other input types.
6. Keep focus-visible, disabled, touch, and reduced-motion behavior intact.\n7. Disabled controls must remain legible and retain a recognizable boundary. Communicate the disabled state with explicit foreground, background, and border styling; do not rely on reducing opacity across the entire control when that makes its label difficult to read. The disabled appearance must remain clearly distinct from the enabled state.
8. Avoid broad resets that erase accessibility affordances, platform text zoom, or the established component-specific dimensions.

## Verification contract

- A CSS contract test must assert that all four control families receive the explicit DM Sans font family and normalized font-rendering properties.
- The test must also protect existing per-control sizing rules and custom select/checkbox treatment from accidental removal.
- Run the full Node test suite and JavaScript syntax checks.
- Use the same mobile viewport for Chromium and Firefox when browser automation is available. Measure controls inside an explicitly visible fixture (never remove hidden classes globally and assume hidden screens have valid geometry). Compare computed font family, font size, line height, weight, letter spacing, padding, border, radius, and rendered width/height for representative buttons, text inputs, selects, textareas, and checkboxes. Treat any zero-sized target as a fixture error, not as a browser difference.
- A CSS contract test is not a substitute for a measured cross-browser run. Record browser availability and any unperformed comparison honestly.

## Non-goals

- No application redesign or global typography redesign.
- No change to the established font-size scale or control heights.
- No database, protocol, IndexedDB, or backend changes.

## Implementation

- Added an explicit `DM Sans` typography baseline to `button`, `input`, `select`, and `textarea`, including normal kerning and disabled synthetic font generation.
- Preserved existing component-specific font sizes, heights, padding, custom select styling, and 18px checkbox styling.
- Preserved the intentional monospace face for invitation payload and diagnostic textareas.
- Added `tests/ui-control-standardization.test.mjs` to protect the shared typography baseline and the existing select/checkbox sizing rules.
- The stylesheet contract test checks source-level invariants. It does not claim that computed geometry has been measured in both browser engines.
