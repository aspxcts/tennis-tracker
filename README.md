# Tennis Tracker: private offline-first cloud app

The original scoring UI is preserved in [TennisTracker582-4.html](./TennisTracker582-4.html).
The app adds a durable IndexedDB workspace, complete-backup preview/import, Supabase
email/password sign-in, incremental record sync, conflict detection, and a PWA shell.
No custom compute service, paid dependency, frontend framework, or build step is required.

Live app: [Open Tennis Tracker](https://aspxcts.github.io/tennis-tracker/).
Source repository: [aspxcts/tennis-tracker](https://github.com/aspxcts/tennis-tracker).

## 1. Create your Supabase project

You own the project and hosting; the coach signs in with a separate app account.

1. Create a Supabase project.
2. Run [supabase/schema.sql](./supabase/schema.sql) in its SQL editor.
3. In Authentication settings, **disable public sign-ups**. Create a confirmed
   email/password user for the coach in Authentication > Users. Do not share your
   Supabase dashboard credentials with the coach.
4. Approve the coach's **Auth user UUID** in the SQL editor:

   ```sql
   insert into public.tracker_allowed_users(user_id)
   values ('REPLACE-WITH-COACH-AUTH-USER-UUID');
   ```

5. In [config.js](./config.js), set `supabaseUrl` to the project HTTPS origin and
   `supabaseKey` to the **publishable key** (or legacy **anon** key).
   These keys are intentionally public. **Never use a secret/service-role key,
   database password, or personal access token.** Secrets do not belong in this app.
6. If needed, use Supabase's administrative user controls to reset the coach's
   password. Self-service sign-up/password-reset screens are not part of V1.

Only approved accounts can use the RPCs. The browser has no direct table access.
Every query is scoped to the signed-in user's UUID, not to an owner ID supplied
by the client. A second approved coach gets a separate, empty workspace.
Sharing individual player records between accounts is a future feature.

## 2. Run locally

Node is needed only for development/tests, not production:

```powershell
npm install
npm test
npm start
```

Open `http://127.0.0.1:4173`. Without Supabase configuration, local scoring,
backup import, and export still work. For a phone, use the HTTPS deployed site;
a plain HTTP LAN IP does not support service workers and Web Locks.

## 3. Deploy the public app

GitHub Pages works, including the existing `/tennis-tracker-beta/` subdirectory.
All application paths are relative. Publish these public assets together:

- `index.html`, `TennisTracker582-4.html`
- `cloud.js`, `cloud-core.js`, `cloud.css`, `config.js`
- `sw.js`, `manifest.webmanifest`, `icons/icon-192.png`, `icons/icon-512.png`
- `.nojekyll` when publishing through GitHub Pages

**Never upload the coach's JSON backup to GitHub Pages or a public repository.**
The backup is private migration input, not a deployable asset. The local server
does not serve JSON backups, and `.gitignore` excludes the existing backup naming
pattern. Avoid uploading the entire folder through GitHub's web UI.

There is no production build step. Icons are included; regenerate them with
`npm run icons` if changing their generator.

The old practice of downloading a single HTML attachment from ChatGPT is no
longer the installation method. Open the hosted app and install it from Chrome's
menu (or Add to Home Screen on iPhone). Direct `file:` opening retains the
legacy local-only app, without cloud/PWA support.

## 4. Safely migrate the old phone

1. On the old phone, use Settings > Data > Export complete backup. Copy it to
   a computer and a second safe location. Do not clear the old phone.
2. In the **hosted app**, open **Settings > Data > Cloud & backup**. (A small
   notice also appears above the bottom bar when something needs attention, such
   as not being signed in yet. It has an × to hide it and stays out of the way
   when everything is fine.)
3. **Before linking a cloud workspace**, select the backup. Review all collection
   counts and the point count. Choose Restore and verify. A recovery JSON of the
   previous device workspace downloads before replacement. Confirm it downloaded.
4. Import validates IDs, duplicates, version compatibility, all collection
   counts, and point counts. It reads the saved IndexedDB workspace back and
   compares every imported record. Future-version and embedded-media backups
   are rejected without replacing the existing workspace.
5. Sign in as the coach. Check that the cloud workspace is empty, then choose
   **Upload this device and verify cloud copy**. This uploads all collections,
   not only matches, preserving IDs and ordering. The upload is atomic.
6. Wait for cloud verification. Independently open **Verify cloud copy** after
   later syncs whenever desired.
7. On the new phone, open the hosted app, sign in with the **same coach account**,
   and choose **Download cloud to this device**. It verifies the local restore.
8. Inspect old match scores, notes, training, lessons, and attendance. Keep the
   old phone and external backup until satisfied.
9. Install the app. In Settings > Data > Cloud & backup, check that the offline shell is installed
   and request persistent device storage. Turn off internet, log a test change,
   reload, then reconnect and confirm it synchronizes.

The supplied migration file has 48 players, 33 matches, and 3,608 logged points.
Do not treat these historical counts as permanent limits.

Import into an already-populated linked cloud workspace is intentionally blocked:
it is not a destructive cloud restore/merge tool. Repeated sync after a failed
request is safe: IDs are stable and revisions prevent duplicates/overwrites.

## Storage, synchronization, and limitations

- **Offline first:** scoring saves to IndexedDB independently of cloud requests.
  The legacy localStorage/device snapshots remain for compatibility, but the
  cloud-enabled app restores its authoritative IndexedDB workspace at startup.
  A visible error replaces any false "saved" claim when a managed write fails.
- **Sync:** changed records are queued locally and sent shortly after edits,
  on reconnection, on return to the foreground, and on a visible-page 60-second
  check. Only incremental cloud changes download. The app must be open to sync;
  background syncing while Android closes the app is not promised.
- **Concurrency:** one tab may write a device workspace at a time (Web Locks).
  Cloud writes compare an owner-scoped revision under a database transaction lock.
  Non-overlapping changes merge; conflicting edits/deletions are not overwritten.
  Choose device or cloud versions of conflicting records after exporting a
  recovery copy. Resolution applies to all listed conflicts; use the recovery
  file if manual record-by-record reconciliation is necessary.
- **Active work:** incoming cloud changes are deferred while scoring or editing.
  Finish editing, return Home, then Sync now. This deliberately prefers data
  safety over live multi-device editing. Complete live points on one device.
- **Device-only media:** actual video/photo/audio and uploaded worksheet blobs
  stay in the original app's local library. Only descriptions, links, notes,
  and transcripts sync. JSON export does **not** contain those files. Preserve
  important originals separately, especially when changing phones.
- **Local-only drafts:** partial live-point UI drafts stay on the originating
  device. Completed point logs, match scores, and saved notes sync.
- **Resetting data:** Settings > Clear all app data resets the workspace. On a
  linked device, those deletions also synchronize to the cloud. Export a backup
  first; this is not a way to log out or prepare a second phone.
- **Accounts:** disconnect clears stored session tokens but keeps offline data
  and pending changes, bound to the same account/project. It does not erase
  private data on the phone or revoke every server session. Use a device lock.
  For a different account/project on the same computer, use another browser
  profile. Student/Parent profiles in the original UI are **previews only**.
- **Free tier:** Supabase Free can pause for inactivity, has storage/traffic
  quotas, and does not include automatic database backups. Check current
  [pricing](https://supabase.com/pricing), keep external JSON backups, and
  monitor the dashboard. No "free forever" or unlimited-storage guarantee.
- **Batch limits:** initial sync supports up to 5,000 changed records and a
  50 MiB JSON request; import is capped at 50 MiB. Raising these limits or adding
  large-scale batching needs coordinated client/server work.
- **Privacy:** tokens are in local IndexedDB, excluded from exports and service
  worker caches. The cache holds only public app assets, never API responses.

## Updating the application

Changes normally come from ChatGPT and are published from inside the app; see
[COACH-GUIDE.md](./COACH-GUIDE.md) for the coach's view and the next section for setup.
An installed phone is offered "New app version ready: tap to install". The service
worker version is derived from a hash of the public files by the publish step, so
**never edit `VERSION` in `sw.js` by hand** when publishing that way. A new worker
precaches the whole shell before it can activate, flushes device saves, and
reloads. Unsynced records survive updates in IndexedDB. Before a new build first
touches the data, the device keeps a copy (the last 3) under Cloud & backup >
Safety copies, because the cloud keeps no history. Do not remove browser storage
or change deployment origin/path as an update mechanism.

If you change files yourself (outside the pipeline), run the same steps locally:
`node scripts/integrate.js <file.html> TennisTracker582-4.html`, then
`npm run sw-version` (a test fails until you do, because phones only notice an update when
the worker's `VERSION` changes), then `npm test`, then commit and push; the **Deploy site**
workflow publishes it.

## 5. How ChatGPT updates stay connected to the backend

ChatGPT returns a complete replacement HTML file, which would normally lose the
cloud hooks. The pipeline makes that safe:

1. **Integrator** (`integrate.js`): every hook is a named, whitespace-tolerant
   anchor marked `TT-CLOUD` in the file. Missing hooks are restored; ones that cannot
   be are reported by name and block publishing. Idempotent; accepts the original
   file, the current file, or anything in between. `node scripts/integrate.js` runs it.
2. **Preflight** in the app (App updates in Cloud & backup): hooks, syntax, and that
   the file descends from the live build (`<meta name="tt-build">`). A chat that keeps
   editing its own previous answer is accepted; an old chat is refused with a clear message.
3. **Publish**: the app uploads the file (gzip) to the private `app-inbox` bucket and calls the
   `request-publish` Edge Function, which checks the sign-in and approval, validates the
   request, and starts the **Publish app update** workflow.
4. **Workflow**: re-runs the integrator and checks, then `scripts/gate.js` (headless Chrome:
   opens, scores a point, buttons align, saved data fits the cloud format, Cloud & backup is
   reachable, offline worker installs, no script errors), then `npm test`; only then does
   it commit `Publish build N`, tag `build-N`, and deploy Pages.
5. **Rollback**: "Restore this version" publishes an old tag as a new build.

### One-time setup (owner)

1. SQL editor: run [supabase/schema.sql](./supabase/schema.sql) (already done for the backup), then
   [supabase/publish.sql](./supabase/publish.sql).
2. Edge Functions: create `request-publish` with
   [supabase/functions/request-publish/index.ts](./supabase/functions/request-publish/index.ts).
   Turn **off** "Verify JWT" for it (it validates the user's token itself).
3. GitHub: Settings > Pages > Source: **GitHub Actions**. Create a fine-grained personal access
   token for **only this repository** with **Actions: Read and write** (nothing else) and add it as
   the Edge Function secret `GITHUB_PUBLISH_TOKEN`. It cannot push code. Note its expiry and renew it.
4. Pushing the workflow files needs a token with the `workflow` scope
   (`gh auth refresh -h github.com -s workflow`).

Costs: GitHub Actions minutes are free for public repositories; Supabase Edge Functions and
1 GB storage are within the free plan. The free project still pauses after inactivity
(publishing is unavailable until unpaused; scoring and sync of existing data are not affected
on the phone).

Troubleshooting: if **Deploy site** fails, start a *new* run (Actions > Deploy site > Run
workflow); do not use "Re-run failed jobs", because a re-run uploads a second `github-pages`
artifact and the deploy step then cannot choose between them. A failed **Publish app update**
run never changes the live app. The reason is shown in the app and in the run's annotations.
The `GITHUB_PUBLISH_TOKEN` expires (the current one on 2027-11-29): create a replacement
the same way and overwrite the Supabase secret.

## Validation

`npm test` covers lossless record conversion, IDs/order, tombstones, conflicts,
retry idempotency, text-only upload validation, public-key checks, and executes
the actual Supabase SQL in local PostgreSQL (PGlite) with simulated Auth roles,
including the upload-inbox policies. The Edge Function runs against fake Supabase and
GitHub APIs. It also drives real Chrome/Edge (`playwright-core`, no browser download; set
`CHROME_PATH` if the browser is not found) against the local server and a mocked
Supabase: live-scoring button alignment across phone sizes and text scales, the cloud
notice's quiet/attention behavior, the whole app-update loop on a real service worker, the
coach's publish/failure/restore journey, and the publish gate against deliberately broken
copies of the app. `TT_ORIGINAL_HTML=<path to ChatGPT's original file>` additionally proves
the original integrates to exactly the published file.
Real Supabase credentials are not required for these tests. A production
Supabase smoke test and the two-phone offline test remain required after setup.
