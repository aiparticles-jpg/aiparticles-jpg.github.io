# VoiceLink — current architecture and verification

This document describes only the current implementation. It is not a migration plan or historical change log.

## Runtime

- Static browser application hosted by GitHub Pages.
- Supabase Anonymous Auth provides one server-assigned UUID per browser identity.
- Pairwise invitations are single-use 256-bit secrets. The database stores a SHA-256 hash of each active invitation.
- Pairwise contact records use two independent random 64-bit directional surrogates. They are routing identifiers only.
- AES-GCM protects message and call-control payloads end to end.
- The durable pairwise Inbox is authoritative. Realtime notifications wake the SharedWorker; the worker fetches and processes durable rows.
- A single SharedWorker coordinates Inbox processing across open tabs. Web Locks prevent simultaneous calls to the same contact.
- OneSignal delivers push notifications through the current pairwise push flow.
- WebRTC attempts direct peer-to-peer connectivity using STUN. No TURN or TCP audio relay is part of the current design.

## Local storage

The application opens a new IndexedDB database named `voicelink-pairwise`, schema version 1. It creates only pairwise-native stores. It does not inspect, copy, upgrade, or delete data from the retired `voicelink-local` database.

## Supabase application schema

Application-owned tables are in the `private` schema, except `public.diagnostic_sessions`, which stores user-scoped diagnostics. Supabase-managed schemas such as `auth`, `realtime`, `storage`, and `vault` are platform infrastructure and are not application migration targets.

The current database schema baseline is the only schema definition intended for a fresh VoiceLink installation.

## Automated checks

- Pairwise invitation creation and redemption contracts.
- Pairwise envelope encryption and identity validation.
- Durable Inbox sequencing, retries, and SharedWorker processing.
- Call signaling and per-contact call locks.
- Fresh IndexedDB schema creation.
- Browser startup and deployment cache-busting.

Tests must not create or depend on UUID-era contacts, message tables, legacy invitation records, or old IndexedDB stores.
