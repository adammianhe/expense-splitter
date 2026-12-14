# Supabase: security rollout and local setup

## What is in this folder

| Path | What it is |
| --- | --- |
| `migrations/20261214000001_security_rpcs.sql` | Step 1. Purely additive: owner token table, `private` helper schema, every RPC, the realtime broadcast trigger, grants. Safe while the old app is live. |
| `migrations/20261214000002_enable_rls_and_lock_storage.sql` | Step 2. Turns on RLS, revokes table access, locks storage writes, removes session tables from realtime. The old app stops working after this. |
| `migrations/20261214000002_enable_rls_and_lock_storage.down.sql` | Rollback for step 2 only. Run by hand if step 2 breaks something. |
| `local/baseline.sql` | LOCAL ONLY. Rebuilds the hosted tables so the local stack has something to migrate. Never run it on the hosted project. |
| `config.jsonc` | Local stack config. Migrations are turned off here on purpose (see "Local development"). |

The hosted tables were made in the dashboard, so these migrations are run by
hand in the SQL editor. Do not use `supabase db push` or `supabase link`
against production.

## Rollout checklist

Do these in order. Each step says how to check it worked.

1. **Merge PR 1 first** (billing engine). Wait for the production deploy.
2. **Run migration 1 in the SQL editor.** Paste all of
   `migrations/20261214000001_security_rpcs.sql` and run it. It only adds
   things, so the live (old) app keeps working.
   - Check: the Table editor shows `session_secrets`; Database > Functions lists
     `get_session_bundle`, `create_session` and the rest.
   - Date note: sessions made by the old app before **2026-12-21 00:00 UTC**
     can claim an owner token until **2027-01-04**. If you run this step
     after 2026-12-21, first change the date in `private.legacy_cutoff()` near
     the top of the file to the day you will merge PR 2.
3. **Add `SUPABASE_SERVICE_ROLE_KEY` to Vercel** for **Production and
   Preview** (Project > Settings > Environment Variables). Get it from
   Supabase > Project Settings > API keys (service_role / secret key). Never
   give it a `NEXT_PUBLIC_` prefix. Redeploy the preview after adding it.
   While you are in the dashboards, also set these once in Supabase:
   - Storage > `session-uploads` bucket > Edit: set the **file size limit to
     5 MB**. The upload route checks size too, but the bucket limit is what
     actually stops a bigger file.
   - Realtime > Settings: make sure **public channels are allowed** (the
     "private channels only" / "allow public access" option must allow public
     access). The app listens on public broadcast channels named
     `session:<id>`.
4. **Test the PR 2 preview deploy.** It talks to the production database, so
   use a throwaway session:
   create a session with a receipt and a QR, open the link in a second browser,
   add your name, tick, share an item, accept the share as owner, pay, verify,
   unverify, use Reset, then check the home screen list. Changes should show
   up in the other window within a second.
5. **Merge PR 2** and wait for the production deploy.
6. **Open each of your active sessions once as owner** on the device you made
   them on (or signed in with the account linked to them). The app claims the
   legacy owner token automatically. Each session only needs one visit.
7. **Run migration 2 in the SQL editor:**
   `migrations/20261214000002_enable_rls_and_lock_storage.sql`.
8. **Smoke test production:** open a session as owner and as a friend, tick,
   pay, verify, upload a receipt. Optionally, in the browser console of any
   page, confirm that `fetch('<project-url>/rest/v1/sessions?select=id', { headers: { apikey: '<anon key>' } })`
   returns an error or an empty list.
9. **If something breaks:** run
   `migrations/20261214000002_enable_rls_and_lock_storage.down.sql` in the SQL
   editor. That reopens tables, storage and realtime the way they were. Step 1
   stays (it is harmless) and the new app keeps working.

## Local development

Needs Docker and the Supabase CLI (`npx supabase`).

```bash
npx supabase start
```

```bash
scripts/local-db-setup.sh
```

`local-db-setup.sh` loads `local/baseline.sql` and then every migration
(skipping `.down.sql`). It refuses any database that is not on localhost.
Use `--step1` to load only migration 1, which is how production looks between
rollout steps 2 and 7. To start over, run `npx supabase db reset` and then the
script again.

Migrations are disabled in `config.jsonc` because the CLI would run them
before the baseline exists (and would also try to run the `.down.sql` file).

Run the app against the local stack. Get the keys from
`npx supabase status -o env` and put them in `.env.local`:

```
NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
NEXT_PUBLIC_SUPABASE_ANON_KEY=<ANON_KEY>
SUPABASE_SERVICE_ROLE_KEY=<SERVICE_ROLE_KEY>
```

Then, with `npm run dev` running:

```bash
SMOKE_ANON_KEY=<ANON_KEY> npm run smoke:security
```

The smoke test uses only the anon key and checks that tables can't be read or
written directly, that owner actions need the token, that the last unit of an
item can't be double-claimed, that uploads need the owner token, and that an
owner account link can't be forged.

If image pulls from the default registry are blocked on your network, set
`SUPABASE_INTERNAL_IMAGE_REGISTRY=docker.io` before `supabase start`.
