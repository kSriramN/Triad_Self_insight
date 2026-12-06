# Triad — Self Insight PWA

Offline-first PWA for tracking:
1. Thoughts
2. Situations
3. Behaviours

## Run
Serve this folder over HTTP (service workers require localhost/HTTPS):
`python -m http.server 8080`

Open http://localhost:8080

## Enable account sync with Supabase

1. Create or select a Supabase project. Keep the Data API enabled. In **SQL Editor**, run [the check-ins migration](supabase/migrations/202612070001_check_ins.sql) once. If you manage your project with the Supabase CLI, apply it through your migration workflow instead. The migration grants access only to authenticated users. Postgres checks the session's user ID on every read, insertion and removal.
2. In Supabase **Authentication**, enable the Email provider and keep email confirmation enabled. Set **Site URL** to the deployed app URL, including the repository path and trailing slash for GitHub Pages. Add the exact app URLs to **Redirect URLs**, such as `http://localhost:8080/` for local testing and your deployed URL for production.
3. Copy the **project URL** and **publishable key** from the Supabase Connect dialog or API settings into `supabase-config.js` as `url` and `publishableKey`. The app accepts an HTTPS project URL ending in `.supabase.co` without a trailing slash, and a key beginning with `sb_publishable_`. The config is served publicly. Keep database passwords, `sb_secret_` keys and `service_role` keys out of it and out of GitHub.
4. Serve or deploy the static files using the same origin as the existing app. Open **Settings → Account sync** to create an account or sign in. Leave both values blank to run in local-only mode.

See Supabase's [API keys](https://supabase.com/docs/guides/getting-started/api-keys), [redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls) and [row-level security](https://supabase.com/docs/guides/database/postgres/row-level-security) guides.

## Move existing check-ins into an account

1. On the existing app origin and browser profile, export a backup from **Settings** while signed out.
2. Sign in to the intended account. Choose **Copy local check-ins to this account** and verify the email in the confirmation.
3. Check the sync status, then verify the check-ins on a second signed-in browser. The copy preserves IDs, timestamps and the original records in the signed-out journal. The automatic copy option can be claimed once per browser database. A JSON export can also be imported explicitly into an account, including when changing hosting origin.

## Offline and deletion behavior

Open the deployed app online first so the PWA can cache its shell and the pinned Supabase client. With a usable signed-in session, account check-ins are saved to an account-specific IndexedDB journal before syncing. The app retries on reconnect, while open, and through **Sync now**. Sign-in, email confirmation and session renewal require a connection. Pending check-ins remain on the device if a session expires. Sign back into the same account to resume syncing.

Signed-out check-ins remain in the separate local journal. The account cache and queue stay on the device after sign-out, and the app only displays them to the matching signed-in account. IndexedDB uses the browser's storage protections and can be accessed by someone with control of that browser profile. Clearing site data removes local-only records and pending changes.

Account imports and retrying uploads preserve the first server record for an ID. **Delete saved account check-ins** queues deletion of the account check-ins currently stored on the device. Sync first to include records from your other devices. Once synced, deleted rows keep only the owner and check-in ID so stale devices cannot recreate the journal content. An export made before deletion remains a separate backup.

## Architecture
- UI: semantic HTML + CSS, mobile-first
- State: small explicit UI state object
- Persistence: IndexedDB with optional Supabase Postgres sync
- Offline: service worker cache
- Insights: explainable rule-based pattern engine
- Export: local JSON

## Product principle
Insights are hypotheses, not diagnoses. The app should show the evidence behind each insight.

## Releasing

Bump `VERSION` in `sw.js` on every release. The offline cache is named after it, and every other cache is deleted when the new version activates, so users pick up the new code on their next visit.

## Backup

Settings has Export and Import for the current journal. Exports carry a `schemaVersion`. Importing the same file twice does not create duplicates, and invalid records are skipped and reported.

## Verify a deployment

- In one account, save a thought-first check-in, go offline, save another, and reconnect. Confirm both appear once in a second browser signed into the same account.
- In a different account and while signed out, verify that neither account's check-ins are visible. In a staging project, also verify that the Data API returns no rows for another owner's ID and rejects inserting a row for that owner.
- Upgrade with an existing local journal. Check that it still appears signed out and that copying it requires confirmation. Confirm that repeating sync or importing the same backup does not duplicate records.
- Delete a synced check-in through **Delete saved account check-ins**, then sync another signed-in device. Reimport the prior backup to verify the deletion marker prevents restoring the same account ID.
