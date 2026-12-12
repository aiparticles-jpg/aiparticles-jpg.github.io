# VoiceLink — Invitation package redesign (provisional)

**Status:** предварительно зафиксированная схема; реализация не начиналась.  
**Scope:** содержимое invitation package, создание invitation ID и передача OneSignal Subscription ID через redemption.  
**Important:** подтверждение принадлежности Subscription ID пользователю остаётся открытым вопросом и намеренно не решено этим документом.

## 1. Version format

The invitation package version identifies a schema revision, not an individual invitation.

- First schema revision released on a date: `YYYY-MM-DD`.
- Further schema revisions made on the same date: `YYYY-MM-DD_2`, `YYYY-MM-DD_3`, etc.
- No suffix is added merely because multiple invitations are created on the same day.
- Individual invitations are distinguished by `invitation_id`.

## 2. Provisional invitation package

The package should contain only:

- `version` — schema revision in the format above.
- `invitation_id` — one-time random invitation capability.
- `display_name` — optional display name.

The package should no longer contain:

- `user_id`
- `push_subscription_id` (OneSignal Subscription ID)

The server-side redemption flow must identify the inviter from the registered invitation record and authenticated Supabase context; the package itself does not carry a user identity field.

## 3. Invitation ID generation

**Preferred direction, not yet implemented:** generate `invitation_id` on the Supabase side inside the invitation-creation RPC.

Expected flow:

1. Browser requests creation of an invitation.
2. Supabase generates a cryptographically random 256-bit identifier.
3. Supabase stores only its SHA-256 digest.
4. Supabase returns the raw identifier once to the browser.
5. Browser places it in the invitation package.

Current implementation differs: the browser currently generates the 32-byte value and Supabase registers its hash. This must not be described as already migrated.

## 4. OneSignal Subscription ID handoff

The push provider is **OneSignal**.

Provisional target flow:

### Invitation creation

1. Browser obtains its current OneSignal Subscription ID.
2. Browser submits that value to Supabase as part of invitation registration.
3. Supabase stores it with the invitation record.
4. The Subscription ID is not embedded in the invitation package or URL.

### Invitation redemption

1. Recipient browser redeems `invitation_id`.
2. Supabase atomically redeems the invitation and returns the inviter's stored OneSignal Subscription ID to the recipient browser as part of the redemption result.
3. Recipient browser explicitly passes that Subscription ID to the Render push backend.
4. Recipient browser also persists the Subscription ID locally, preserving the existing local-use model.
5. Render uses the explicitly supplied Subscription ID for the push operation. **Render must not query Supabase or otherwise access the database to retrieve this value.**

The exact request/response shape, validation, persistence, and retry behavior remain to be specified during implementation.

## 5. Subscription ID authenticity — OPEN DECISION

Not decided.

The design must prevent an invitation creator from registering another person's OneSignal Subscription ID and causing notifications to be routed to that other person's device.

Questions still open:

- How can the system establish that the Subscription ID submitted by the browser belongs to the inviter?
- Can OneSignal Identity Verification or another OneSignal-supported mechanism provide a suitable proof?
- What proof, if any, should Supabase issue at redemption for Render to verify locally?
- Can this be done without Render querying Supabase?

**No encryption decision has been made.** Encrypting the Subscription ID alone does not prove ownership or prevent a malicious client from submitting somebody else's ID. Do not treat encryption as the solution to the authenticity problem.

This issue must be researched and agreed before implementing the new Subscription ID handoff.

## 6. Explicit constraints

- Do not put `user_id` or OneSignal Subscription ID in the invitation package.
- Do not make Render query Supabase for Subscription ID or other recipient-routing data.
- Browser explicitly supplies the Subscription ID to Render after redemption.
- Keep Subscription ID locally in the browser after redemption, as in the existing flow.
- Do not implement the redesign until the open authenticity question and the remaining protocol details are agreed.

## 7. Implementation status

Documentation only. No application code, Supabase schema/RPC, Render backend, or OneSignal configuration has been changed by this plan.
