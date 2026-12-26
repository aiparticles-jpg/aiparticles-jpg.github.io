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
4. Preserve the existing explicit control sizing and box model (`box-sizing: border-box`), including the 42px minimum select height, existing input padding, and custom 18px checkbox. The Paste/QR action pair uses equal-width columns at every viewport. Its labels may wrap vertically; the group is 248px wide on wider layouts and expands to the available width on narrow screens.
5. Keep browser-native select and checkbox appearance disabled where VoiceLink already supplies its own visual treatment. Do not apply the custom checkbox treatment to radio buttons or other input types.
6. Keep focus-visible, disabled, touch, and reduced-motion behavior intact.
7. Disabled controls must remain legible and retain a recognizable boundary. Communicate the disabled state by applying exactly 30% opacity (70% transparency) to the entire button. Keep its enabled foreground, background, and border unchanged; do not substitute a different disabled color.
8. The Paste and QR action buttons share equal flex columns at every viewport. On wider layouts the action group has a fixed 248px width; on narrow screens it expands to 100%. Set `min-width: 0` and allow label wrapping so browser-specific Cyrillic text metrics cannot redistribute the row's width according to intrinsic min-content sizes.
9. Avoid broad resets that erase accessibility affordances, platform text zoom, or the established component-specific dimensions.

## Disabled-state color invariant (2026-12-26)

Disabled state changes only opacity, never the semantic color family or base colors of the action.

- Every disabled button is rendered at exactly `opacity: 0.3` (30% opacity (70% transparency)), including its background, border, text, and icon.
- Do not change the button's enabled foreground, background, or border to simulate a disabled state. The primary remains the same green, secondary the same neutral/slate, and danger the same red; the 30% opacity (70% transparency) communicates unavailability.
- Apply this rule to every disabled button throughout the application, including sticky footer actions and icon-only utility buttons. No component-specific disabled color override may replace the enabled color.
- This applies to the HTML disabled state (`:disabled`), not to a toggle's ordinary off state.
- Stateful call controls are governed by their explicit state selectors; do not change microphone styling while correcting speaker styling, or vice versa.

## Mandatory visual-bug verification protocol (2026-12-26)

For every visual bug, code inspection or a CSS assertion alone is insufficient.

1. Capture the affected screen in the actual target viewport and browser before changing code.
2. Inspect the screenshot and identify the exact element, visible state, and mismatch against its intended peer. If the screenshot does not make the intended state unambiguous, stop and clarify rather than guessing.
3. Add or update a browser regression assertion that represents the observed state and checks the relevant rendered geometry/colors/visibility.
4. Apply the smallest targeted fix; avoid changing neighboring controls that were already correct.
5. Repeat the same browser scenario and capture a new screenshot after the change.
6. Visually inspect the new screenshot in each supported browser. Compare it with the baseline and the neighboring controls. Do not report a visual bug as fixed until the rendered result has been inspected.
7. Keep before/after screenshots in the workflow artifact and report any browser or viewport that was not visually checked.

For call controls, the screenshot fixture must explicitly set the state being illustrated (e.g. speaker off) rather than merely removing the hidden class. Assert both the visible caption and the state-specific button/icon colors. Keep microphone and speaker state fixtures and assertions separate. The microphone, speaker, and camera share the same off-state treatment: darker slate surface and darker slate glyph/caption. Their on states use brighter surfaces and light glyphs/captions. The caption inherits the control foreground so its color always follows the state.

For microphone, speaker, and camera toggles, the off state is distinct from `disabled`: use the shared subdued off-state surface (`#223045`) and muted slate foreground (`#91a2bb`) for both glyph and caption. On states use brighter surfaces and light foregrounds. Do not apply the 50% disabled opacity merely because a toggle is off. If a toggle is actually disabled/unavailable, the global 50% disabled rule still applies.

For invitation screens, capture the pending state and assert that Share remains disabled until the invitation URL is ready. Verify the vertical gap between the URL field and Share action. The gap should match the standard 10px field-to-action spacing.

## Verification contract

- A CSS contract test must assert that all four control families receive the explicit DM Sans font family and normalized font-rendering properties.
- The test must also protect existing per-control sizing rules and custom select/checkbox treatment from accidental removal.
- Run the full Node test suite and JavaScript syntax checks.
- Use the same mobile viewport for Chromium and Firefox. Wait for the application boot marker, then open the Add Contact screen through its actual visible Add Contact action, then enter a syntactically valid invitation through the real textarea input event so the name-entry section appears through application logic. The test stubs only the remote invitation-preview response as a new/unredeemed invitation; it does not force visibility by editing screen or control classes. Explicitly load `700 13px DM Sans`, then wait for `document.fonts.ready` and record the loaded font faces before measuring so a temporary fallback-font flash or a failed webfont request is not mistaken for stable browser geometry. Reveal the optional response-name checkbox by entering a name in its real input. Measure the visible back button, Paste button, invitation textarea, contact-name input, response-name input, checkbox, and disabled primary action. The primary action's disabled property is set explicitly after the real form flow to measure its disabled appearance; wait for the 150ms CSS background transition to finish before sampling the computed disabled colors. Compare computed font family, font size, line height, weight, letter spacing, padding, border components, radius, and rendered width/height. Allow at most 0.05 CSS px for subpixel geometry rounding; explicitly assert that Paste and QR action buttons have equal widths. The internal peer selector remains excluded because it is not user-visible. The initial Paste/QR row must be measured with both actions visible when the browser supports QR scanning; their widths must be equal regardless of the label's intrinsic text width. Treat any zero-sized target as a fixture error, not as a browser difference.
- A CSS contract test is not a substitute for a measured cross-browser run. Record browser availability and any unperformed comparison honestly.

## Latest verified measurements

Verified 2026-12-26 with Playwright against Chromium and Firefox using a 360×800 CSS-pixel viewport and device scale factor 2. DM Sans loaded successfully in both engines.

- Paste and QR buttons: each measured 159.50px wide in both browsers. Height was 57.19px in Chromium and 57.20px in Firefox (0.01px difference).
- Both action buttons occupy equal columns; the different intrinsic Cyrillic text widths do not change the layout.
- Historical pre-change baseline: the disabled Add button was 328×64px with opacity 1. This measurement predates the new 70%-transparency rule and must not be treated as current verification.
- Text inputs, invitation textarea, response-name input, checkbox, and back button passed the cross-engine typography and geometry assertions.
- Cross-browser measurement workflow run 51860471976: passed. Full repository tests and contact-import browser scenarios run 51860620368: passed. Browser/module syntax and Edge Function type checks run 51860620431: passed. GitHub Pages deploy for the disabled-background CSS change run 51860457119: passed.

These results establish parity for the measured Add Contact controls at this mobile viewport; the later 2026-12-26 browser run also measured the same screen at 768×1024. They do not claim that every screen, operating-system font configuration, or browser version has been exhaustively measured.

## Confirmed Firefox typography finding (2026-12-26)

The larger text in Firefox Android was caused by Firefox's automatic font-size scaling setting. Setting Firefox's font size to 100% and disabling automatic scaling made VoiceLink visually match Chromium. This was a browser accessibility preference, not a CSS sizing defect. This typography task is closed; do not add browser-specific font-size overrides or roll back the shared font baseline to compensate.

## Non-goals

- No application redesign or global typography redesign.
- No global change to the established font-size scale or control heights; only the narrow-screen Paste/QR row may grow vertically to accommodate wrapped text.
- No database, protocol, IndexedDB, or backend changes.

## Implementation

- Added an explicit `DM Sans` typography baseline to `button`, `input`, `select`, and `textarea`, including normal kerning and disabled synthetic font generation.
- Preserved existing component-specific font sizes, input padding, custom select styling, and 18px checkbox styling. The mobile Paste/QR buttons are allowed to grow vertically when the QR label wraps.
- Preserved the intentional monospace face for invitation payload and diagnostic textareas.
- Added `tests/ui-control-standardization.test.mjs` to protect the shared typography baseline and the existing select/checkbox sizing rules.
- The stylesheet contract test checks source-level invariants. The Playwright measurement checks actual visible Add Contact controls in Chromium and Firefox; it is not a claim that every control on every screen has been measured.


## Action button icon and style standard (2026-12-26)

- Every static action button uses a meaningful inline SVG icon; the VoiceLink brand button uses its existing brand mark. Contact-list rows are selectable items, not action buttons, and keep their contact avatar instead of a redundant action glyph.
- Standard inline action icons use a 24×24 viewBox rendered at 18×18 CSS px, a 1.8px rounded stroke, and current text color. The standard gap between icon and label is 8px. Contextual icon-only controls use 16–20px; dock navigation uses 24px; circular in-call controls use 22px.
- Use action-specific metaphors consistently: clipboard, QR scan, save, trash, cancel, notification bell, person-plus, share, refresh, copy, edit/pencil, and phone/call.
- Keep icon and label inside one flex row. Dynamic copy-confirmation labels update the label span without removing the icon.

## Rectangular action button system (2026-12-26)

- Primary, secondary, and danger rectangular actions share a common geometry: full available width by default, 48px minimum height (52px for primary), 11px radius, 12px × 16px padding, centered icon/label row, 8px icon gap, and border-box sizing. Color treatment alone communicates the action class.
- Disabled rectangular actions preserve their enabled colors and use exactly 30% opacity (70% transparency) across the entire button.
- Paste and QR remain paired equal-width columns. Diagnostic toolbar actions use a shared fixed width of 128px.
- TCP audio unavailable is a status indicator, not an action: it is rendered as a warning status element, not a disabled button.
- Contact-menu Delete contact intentionally remains a danger-colored menu item. Ordinary menu rows remain neutral.
- Call controls are divided into toggles (microphone, speaker, camera; expose aria-pressed) and one-shot actions (answer, dismiss, reject, hang up, switch camera; no toggle state).
- The hidden internal Connect control and startup recovery Reload control use the primary action class. Startup recovery no longer defines a separate blue button skin.
- Regression checks require both a meaningful SVG and visible label on every rectangular .button except circular call controls. The cross-browser screenshot audit also checks visible rectangular controls and equal Paste/QR widths.

- Dynamic label changes must update only the dedicated label span. Paste/Clear and Scan/Stop states each have their own action-appropriate SVG, and browser tests verify both states without losing the icon.


## Action classes and state semantics (2026-12-26)

VoiceLink distinguishes an action's **purpose/class** from its **availability/state**. A primary action can be disabled while its prerequisites are missing; disabled is not a separate action class.

- **Primary actions**: the main operation for the current screen or flow (for example, Add, Save, Create invitation, Share). Use the primary visual treatment, normally full available width, icon plus visible label. The Share action is primary on the generated-invitation screen, but stays disabled until a usable invitation URL exists and the browser supports Web Share.
- **Secondary actions**: supporting navigation or utility operations (Back, Cancel, Paste, QR scan, refresh). Use the secondary treatment unless a compact diagnostic-only exception is explicitly documented.
- **Danger actions**: destructive or potentially irreversible operations (for example, delete contact, reject call, hang up). Use the danger treatment; ordinary navigation and neutral menu actions must not inherit it.
- **State toggles**: controls that switch a persistent on/off state (microphone, speaker, camera). Their visual state and `aria-pressed` must reflect the actual state, not merely whether the control is enabled. Disabled toggles must remain visually distinct from enabled toggles.
- **One-shot actions**: commands that perform one operation and do not retain an on/off state (answer, dismiss incoming call, reject, hang up, switch camera). Do not model these as toggles.
- **Icon-only diagnostic controls**: compact square icon buttons are permitted for the developer-facing Diagnostics screen only, where the action is unambiguous from its tooltip and accessible name. This exception does not weaken the icon-plus-visible-label rule for ordinary rectangular application actions.
- **Status indicators**: information, not actions (for example, TCP audio unavailable). Render as non-interactive status content, never as a disabled button.

Disabled state is orthogonal to all classes. A control is disabled whenever its required input/result is unavailable or the action cannot currently be performed. In particular, Share must not be enabled while the invitation is still being created or when no invitation URL is present.

## Validation feedback placement (2026-12-26)

Validation and parsing feedback for the invitation URL belongs immediately below the invitation textarea, before the Paste/QR actions or any later form fields. Keep camera/QR scanner progress and device feedback in the scanner status region; do not route URL syntax errors to a distant bottom-of-screen status paragraph.

## Diagnostics compact controls (2026-12-26)

The Diagnostics screen is a developer utility, not a primary user workflow. Its Refresh and Copy controls may be icon-only compact squares to preserve log/search space. They must retain explicit `aria-label` and `title` text, keyboard focus visibility, and disabled-state feedback. This is a scoped exception, not the default for application actions.


## Contact-name uniqueness (2026-12-26)

- The Edit Contact screen checks the proposed name as the user types, excluding the currently edited contact. A conflict is shown immediately below the input and disables Save.
- Save always rechecks. The IndexedDB `pairwise_contacts` readwrite transaction performs the final normalized-name check and write atomically; IndexedDB serializes conflicting readwrite transactions across tabs. A late collision leaves the editor open and shows the save failure directly below the Save button.
- Name comparison uses NFC normalization, trimming, and Russian locale lowercase, matching the existing contact-name domain rules.
- Edit Contact field-to-action spacing is 9px, matching the Add Contact row gap.

## Call-toggle state verification (2026-12-26)

- The screenshot audit must show all six call actions and, on the same image, each of the three toggles in both off and on states.
- Separate call-screen screenshots are also captured for all toggles off and all toggles on. Assertions cover background, foreground, icon visibility, caption color, and state labels.
## Shared-component style invariant — no individual patches (2026-12-26)

This is a mandatory architecture rule, not a visual preference.

- If multiple controls belong to the same visual/behavioral family, they MUST use the same shared component class and the same shared CSS rules for every property that defines that family: geometry, typography, icon sizing/alignment, caption position, spacing, and state presentation.
- A member of a shared family MUST NOT receive individual CSS patches to make it look like its peers. No per-element ID selectors, one-off selectors, duplicate declarations, later override blocks, or viewport-specific exceptions for a single member are allowed to compensate for a mismatch.
- Differences that are genuinely semantic (for example, primary/secondary/danger color, or a toggle's on/off state) must be expressed through documented shared variant/state classes or attributes. They must not fork the shared geometry or typography.
- When a new member joins a family, apply the existing shared classes and rules. Do not copy the declarations into a new selector.
- If a real design requirement cannot be represented by the existing shared component, stop and document the requirement and proposed shared abstraction before implementing an exception. Do not silently add a local patch.
- Refactor existing one-off rules into the shared family before calling the family standardized. Remove obsolete rules and conflicting overrides; do not leave dead or duplicate selectors behind.
- Regression tests MUST assert the structural invariant, not only coincidentally equal computed values. For example, call-action members must share the common action and caption classes, and no per-button caption selector may exist. Where practical, browser tests must compare their rendered geometry and typography at the same viewport.
- Review every CSS change for selector scope and cascade impact. A new individual selector for a member of an existing shared family is a regression unless the exception was explicitly approved and documented first.

**Call-action application:** Answer, hide/dismiss, and reject are members of the same round one-shot call-action family. They share `.call-round-action`, the shared caption pseudo-element rule, and common responsive geometry/typography. Their action-specific differences are limited to the semantic color and icon. No `#answer-incoming`, `#dismiss-incoming`, or `#reject-incoming` caption/geometry/typography patches are permitted.
