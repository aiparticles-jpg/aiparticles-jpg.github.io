# Supabase setup

VoiceLink no longer maintains an application migration chain.

## Fresh project setup

1. Create a new Supabase project with the standard Supabase Auth and Realtime services enabled.
2. Enable Anonymous Sign-Ins in Supabase Auth settings; VoiceLink uses anonymous Auth sessions.
3. In the Supabase SQL Editor, run the complete contents of [`schema.sql`](./schema.sql) once.
4. Run [`verify-schema.sql`](./verify-schema.sql) to check the tables, functions, RLS, grants, resolver signature, and Realtime trigger.
5. Deploy the three Edge Functions from `supabase/functions/` and configure their secrets as described in `backend/README.md`.
6. Confirm the active contracts in `ARCHITECTURE.md`.

`schema.sql` is the current application-schema snapshot, captured from the working VoiceLink project. It creates only VoiceLink-owned objects. Supabase-managed schemas and services (including `auth` and `realtime`) are supplied by Supabase and are not recreated by this script.

This is a one-time clean-install script, not a migration. Do not add incremental migration files or migration runners. When the application database design changes, update the snapshot so it continues to describe the complete target schema for a fresh project.

The script is intended for an empty application schema in a fresh Supabase project. It is not a reset script and must not be run over an existing installation.
