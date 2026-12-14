# Accountless multiplayer

## Deployment

Protocol 3 is the frontend, Edge, and database compatibility version. Confirm the authorized project from the configured URL and `supabase projects list`. A read-only deployment probe found the legacy, unversioned Edge behavior on `ltzhnsqpdtpxlgmdsrpi`. The public Vercel build pointed at that project and returned 404 for `/single`, `/multi`, and `/build-info.json`. The public key could not establish migration history, and the baked-in key received HTTP 401 Invalid API key on the actual Realtime upgrade. The project’s current anon and publishable keys both returned HTTP 101. Verify the dashboard setting and actual delivery with the authenticated deployment checks below.

The historical migration `20260912011311` was recovered from the project ledger and remains unchanged on the server. The three additive migrations install the fair-room tables and version trigger, add atomic match actions and public history, and add the schema health RPC. They retain existing fair rooms and retry receipts. Rooms from the retired pre-fair tables keep their data but cannot be resumed by the fair protocol. Moves played before the second migration are unavailable for full replay.

From the repository root, sign in with the official Supabase CLI and run these steps for the explicitly approved reference. The scoped backup helper uses one read-only data snapshot, verifies all row counts and prints only the backup metadata. Its ignored output contains private game data and seat hashes. Keep it local and restricted.

```powershell
supabase login
supabase projects list
$project = 'ltzhnsqpdtpxlgmdsrpi'
pwsh -File src/multiplayer/backup-hosted.ps1 -ProjectRef $project
supabase migration list --remote=$project
supabase db push --remote=$project --dry-run
supabase db push --remote=$project
supabase migration list --remote=$project
supabase functions deploy multiplayer --remote=$project --use-api --no-verify-jwt
```

Use Supabase CLI 3.x for the `--remote` syntax. If database access or backup verification fails, pause the rollout before applying migrations. The migration list must include `20261214000100`, `20261214000200`, and `20261214000300`. Confirm that `POST /functions/v1/multiplayer` with `{"action":"health"}` returns `apiProtocol: 3`, `databaseProtocol: 3`, `ready: true`, and the complete action list. It also returns the project’s current publishable key or validated anon key, both intended for browsers. The client uses that key after bootstrapping through the Edge Function, so a stale key baked into a frontend bundle does not break Realtime. The response never includes a service-role key or seat credentials. Health verifies the installed schema and enabled notification trigger within Postgres. It takes an actual subscriber receiving a database-origin version event to verify Realtime delivery.

Enable Realtime and leave **Allow public access** enabled. The notification channel uses public Broadcast with a random 122-bit topic capability, so it does not require an Auth user or a browser-issued JWT with custom claims. The topic is given to authenticated seats only, and it has no authority over gameplay. Treat topic URLs and payloads as untrusted. Do not add the game tables to the Realtime publication. Keep browser table and RPC permissions revoked. The migration uses Supabase Cron and the built-in database Broadcast function. Check the Cron job history for `fair-room-maintenance` after deployment.

Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` to the project's URL and its browser key in `.env.local`, then build and test the frontend against the updated function. Promote the `multi-fair` frontend through the site's Vercel deployment. `vercel.json` supplies direct-load rewrites for `/single`, `/multi`, and `/multi/:roomId`. Check these routes and verify that `/build-info.json` reports `multiplayerProtocol: 3` and the intended Git commit. The server receives its standard Supabase URL and service-role key through the Edge runtime. Never put the service-role key into a Vite variable, frontend bundle, or test script. The function's JWT gateway check is disabled because the seat credential is the game's authorization boundary. Use a dedicated Supabase project if other apps require a private-only Realtime configuration.

## Data flow and security

- White creates a room and its seat in a single row insert. Black joins by code in a conditional row update. The code authorizes reserving the available Black seat during the invitation window only.
- The server derives independent 256-bit seat credentials from a domain-separated HMAC of a random client attempt and a server secret. The same attempt can recover the same issued seat after a lost create or join response. Postgres retains their SHA-256 digests. Browsers persist each seat credential under its own room ID. The lobby offers explicit resume and forget actions. Room URLs contain the room ID only, and the landing and single-player routes ignore multiplayer seats. Both protected reads and mutations use that credential. A lost browser credential cannot be recovered from a room code. Treat the browser profile as the seat holder.
- The Edge Function validates input before accessing storage and computes legal updates with the existing movement-power referee. A database row lock checks seat, turn, lifecycle, request ID, and version immediately before commit. Move receipts make retries idempotent, including concurrent retries and retries after later moves. Conflicting requests trigger a position refresh. The browser retries an ambiguous move or resignation once with the same ID. Room creation and join reuse the same result for retries from the same pending attempt. Browser attempt state is scoped to a tab and expires after 15 minutes.
- The database broadcasts a version on the capability topic. The submitting browser sends an advisory notice over its joined socket after a confirmed commit. It retries at most twice if the other seat has not acknowledged the version. A missed database event can therefore recover without polling. Duplicate and older versions are coalesced. Unconfirmed advisory notices back off to 30 seconds. Successful version advances impose no minimum interval between requests. Reconnect, foregrounding, a conflicting action, **Refresh room**, or a one-time check at the room deadline reconciles if the database notice and all peer retries are missed. Recovery polling backs off with jitter during transport failures.
- Changed-state reads return the authorized board and public move delta in one database round trip. Mutation preparation checks the seat and rate limit in one round trip. The transaction returns the committed metadata and public delta, so a normal submission needs no read after commit. Idempotent retries fetch the current authorized view.
- Draw offers can be made on either turn and replace neither the opponent’s offer nor an existing offer. The recipient can accept or decline and the sender can withdraw. The offer survives the sender’s move and is declined when the recipient moves. An accepted draw, a resignation, and a waiting-room close are atomic versioned actions. **Return to menu** keeps the seat resumable. **Play again** creates a new waiting room with a new seat and URL.
- Snapshots omit the opponent’s actual powers, original mapping, private castling rights, and private check data. The public move delta records coordinates, piece IDs, captures, castling, and public promotion choices. Review reconstructs the board from those events and the visual roster without simulating hidden moves. Only the local seat’s own powers are visible in review.
- Presence is a UI hint. Reconnecting does not update the database or determine an outcome. Waiting rooms close at 15 minutes, and games with 60 minutes since activation or the last committed ply are abandoned without a winner. The five-minute Cron cadence bounds background cleanup delay. Protected access also resolves overdue rooms. A resignation awards the other seat the win. Terminal rooms and their receipts are deleted after seven days. DB owners can update `public.fair_settings.active_timeout` and `retention` to change deadlines on future transitions.
- Room attempts are bounded by global and per-source minute buckets. The global limit also applies if the gateway source header can be changed. A seat has its own mutation allowance. Quotas remain vulnerable to sustained malicious invocation traffic reaching the Edge gateway. Monitor that usage at the Supabase project level.

## Verification

```sh
npm test
npm run build
npm install --prefix src/multiplayer/.validation --no-package-lock @electric-sql/pglite playwright-core
node src/multiplayer/postgres-test.mjs
deno check --config supabase/functions/multiplayer/deno.json supabase/functions/multiplayer/index.ts
node src/multiplayer/deployed-test.mjs
```

Set `SUPABASE_TEST_URL` and `SUPABASE_TEST_KEY` to the approved project's URL and browser key for the deployed test. It creates rooms and verifies a database-origin broadcast before playing through the action sequence. The Postgres test executes the migrations and writes actual local PostgreSQL rows in WASM. Its Cron and Realtime hooks are stand-ins. The deployed test is separate and requires real Supabase Realtime and Edge Functions.

The Chromium smoke test uses mocked HTTP and Realtime. After building with a configured browser URL and key, set CHROMIUM_PATH to the browser executable and run `node src/multiplayer/browser-test.mjs`.

For an automated hosted browser run, build and serve the frontend with the approved project settings, set `MULTIPLAYER_TEST_FRONTEND` to that frontend URL and `CHROMIUM_PATH` to Chromium, and run `node src/multiplayer/hosted-browser-test.mjs`. It measures idle state calls and move-to-React time across two separate browser contexts. A `?trace-match=1` query enables browser performance marks for submit, version receipt, state request/response, and React commit. Responses report elapsed Edge time, preparation round trip, referee time, commit round trip, and a database wall-clock timestamp taken during the write. Compare durations within each clock and account for clock offset before correlating browser and database timestamps.

For a manual hosted idle smoke test, enable network recording in two separate browsers or browser profiles. Open a room, allow the initial subscription catch-up to finish, and leave White waiting for 60 seconds. Join as Black and repeat for both browsers. Healthy intervals should show zero new state HTTP requests in each browser and no presence database writes. Realtime socket heartbeat traffic is expected. Record the hosted Cron job separately from room traffic. Disable the socket, play in the other browser, and confirm fallback reconciliation. Re-enable it and verify the catch-up followed by healthy idle. Reload both screens and confirm they restore the correct seats. Run the hosted browser suite with `MULTIPLAYER_TEST_DROP_NOTICES=1` to suppress initial notices for one move and confirm that the retry converges. Retest explicit resign, expiration, and a normal single-player launch.

## Verified hosted rollout

The authorized project applied all three fair migrations after a verified backup of 49 legacy rooms and 88 player rows. The active multiplayer Edge deployment is version 10 and reports API and database protocol 3. Hosted tests verified a database-origin join event, automatic remote moves after two notices were dropped, draw controls, resignation, a new room, reload, explicit resume, and waiting-room closure in separate Chromium sessions using the production frontend build on localhost. Both idle windows had zero scheduled state calls. The privileged hosted fixtures separately verified expiry and normal checkmate. GitHub integration owns the public frontend deployment.

## Scoped hosted fixtures

The optional `node src/multiplayer/hosted-fixtures-test.mjs` checks expiry and a movement-power checkmate through the real Edge Function. Set `SUPABASE_TEST_PROJECT_REF` and `SUPABASE_TEST_CLI` in addition to the hosted-test URL and browser key. Use the authenticated native Supabase CLI executable. This script creates its own rooms first and limits each setup update to the exact room ID, its White seat hash, and its expected version and status.

## Local latency comparison

The two-context Chromium fixture uses mocked HTTP and Realtime. Both builds used the same UI and transport fixture, with only the version scheduler changed. In each direction the receiver refreshed immediately before the sender submitted a move. The previous scheduler displayed the two moves in 1,923 and 1,908 ms. The updated scheduler displayed them in 95 and 100 ms. One move used the database-style notice and the other used the peer notice after the fixture dropped the database-style one. Each pair used a single opponent fetch per move despite duplicate notices. Both builds returned zero scheduled state calls during simulated one-minute healthy waiting and active periods. The resignation scenario recorded six database-style emissions and twelve peer emissions, including initial subscription and reconnect notices. The fixture counts emissions, while Supabase billing counts fan-out as well.

## Capacity estimate

For 1,000 completed matches with 60–100 plies:

| Resource | Planning estimate | Free allowance |
| --- | --- | --- |
| Edge invocations | 120k–200k move and opponent-state calls, plus approximately 20k for setup, reconnects, abandoned rooms and retries. Budget 165k–255k including transport overhead and draw actions. | 500k per month |
| Realtime messages | Budget 500k–1 million for database fan-out, client notices and receipts, bounded retries, draws, joins, presence churn, and reconnects. Client notices use the existing sockets. | 2 million per month |
| Egress | At 8 KiB per full private view, 120k–200k views cost 0.98–1.64 GB. Budget up to 2 GB for player-facing traffic including retries and Realtime payloads. Separately allow about 1.1–2 GB for two compact authoritative reads per ply if metered at 9 KiB each. Project-wide traffic and wire compression require measurement. | 5 GB uncached included |
| Live database data | At an assumed 100 KiB per completed room including receipts and indexes, seven days of completed matches average roughly 24 MB. Budget at least 100 MB including churn, housekeeping and database overhead. Measure table, WAL, and database size under load. | 500 MB database size |
| Realtime peak connections | A 30-minute average match gives about 1.4 active players on monthly average. Shared play times, waiting rooms, test sessions, and multiple tabs determine the peak. Monitor rather than extrapolating a peak from an average. | 200 peak |

The old 1.5-second timer scheduled approximately 40 state calls per minute per tab, or 80 with two players. Each authenticated state call attempted a presence write. The new healthy idle path schedules zero such calls or writes. Ten deterministic random games sampled 958 plies locally. Mean uncompressed JSON was 8,994 bytes per authoritative position and 7,781 bytes per next-player view, before the response envelope and transport overhead. The capacity model assumes ordinary play and needs hosted usage measurements, especially for egress from internal database traffic and peak connections.

[Supabase billing and included usage](https://supabase.com/docs/guides/platform/billing-on-supabase), [Broadcast delivery](https://supabase.com/docs/guides/realtime/broadcast), [Realtime authorization](https://supabase.com/docs/guides/realtime/authorization).
