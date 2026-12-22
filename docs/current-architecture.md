# VoiceLink — current architecture and verification

This document describes the current VoiceLink implementation.

## Runtime

- Static browser application hosted by GitHub Pages.
- Supabase Anonymous Auth provides an internal server identity for authorization. It is not a contact identifier and is never included in plaintext message payloads.
- Pairwise invitations are single-use 256-bit secrets. The database stores a SHA-256 hash of each active invitation.
- Pairwise contact records use two independent random 64-bit directional surrogates. They are routing identifiers only.
- AES-GCM protects message and call-control payloads end to end.
- The durable pairwise Inbox is authoritative. Realtime notifications wake the SharedWorker; the worker fetches and processes durable rows.
- A single SharedWorker coordinates Inbox processing across open tabs. Web Locks prevent simultaneous calls to the same contact.
- A stateless Render endpoint validates encrypted push permissions and forwards notifications to OneSignal. It carries no message or call signaling traffic.
- OneSignal delivers push notifications through the current pairwise push flow.
- WebRTC establishes direct peer-to-peer connectivity using STUN. No TURN relay or TCP audio fallback is part of the current implementation.

## Local storage

The application stores local state in the `voicelink-pairwise` IndexedDB database, schema version 1, using pairwise-native stores.

## Supabase application schema

Application-owned tables are in the `private` schema, except `public.diagnostic_sessions`, which stores user-scoped diagnostics. Supabase-managed schemas such as `auth`, `realtime`, `storage`, and `vault` are platform infrastructure.

The current database definition is kept in one schema baseline: `supabase/migrations/20261222120000_current_pairwise_schema.sql`. It contains the active `public` and `private` schema for fresh installations.

## Automated checks

- Pairwise invitation creation and redemption contracts.
- Pairwise envelope encryption and identity validation.
- Durable Inbox sequencing, retries, and SharedWorker processing.
- Call signaling and per-contact call locks.
- Fresh IndexedDB schema creation.
- Browser startup and deployment cache-busting.


