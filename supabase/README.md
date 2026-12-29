# Supabase schema management

VoiceLink has no application migration chain, migration runner, or runtime schema upgrade. The application expects the Supabase database to already have the schema required by the deployed version.

## Existing project

When the database design changes:

1. Determine the exact SQL changes required by the new application code.
2. Apply those changes separately to the existing Supabase project, for example in the Supabase SQL Editor.
3. Verify the resulting structure with the relevant checks in [`verify-schema.sql`](./verify-schema.sql).
4. Deploy the application code that depends on the updated schema only after the database is ready.

Do not recreate an existing project or database just to apply a schema change. Do not add SQL that the application automatically runs at startup. Do not introduce a migration runner or a growing chain of migration files. Database changes are deliberate, out-of-band operations.

## Current schema reference

[`schema.sql`](./schema.sql) is the canonical snapshot of the current complete VoiceLink application schema, captured from the working project. It describes the target state and creates only VoiceLink-owned objects; Supabase-managed schemas and services (including `auth` and `realtime`) are supplied by Supabase.

Use this snapshot as the reference when reviewing the complete schema. It is not a reset script and must not be blindly executed over an existing installation. For an existing project, apply only the specific SQL statements needed to bring it to the target state.

## Optional fresh project setup

For a genuinely new, empty Supabase project:

1. Enable Anonymous Sign-Ins in Supabase Auth settings; VoiceLink uses anonymous Auth sessions.
2. In the Supabase SQL Editor, run the complete contents of [`schema.sql`](./schema.sql) once.
3. Run [`verify-schema.sql`](./verify-schema.sql) to check the tables, functions, RLS, grants, resolver signature, and Realtime trigger.
4. Deploy the Edge Functions from `supabase/functions/` and configure their secrets as described in [`backend/README.md`](../backend/README.md).
5. Confirm the active contracts in [`ARCHITECTURE.md`](../ARCHITECTURE.md).
