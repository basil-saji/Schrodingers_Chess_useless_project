# Accountless multiplayer

## Deployment

Use a disposable Free project for validation. A deployment replaces the previous multiplayer protocol. Existing rooms cannot resume on the new client. Export or retire the legacy tables separately according to your retention requirements. The migration revokes browser access to those tables if they exist.

From the repository root with Docker running for the local stack, or using a linked disposable project for hosted validation:

```sh
supabase start
supabase db reset
supabase functions serve multiplayer --no-verify-jwt
```

```sh
supabase login
supabase link --project-ref YOUR_DISPOSABLE_REF
supabase db push --dry-run
supabase db push
supabase functions deploy multiplayer --no-verify-jwt
```

Enable Realtime and leave **Allow public access** enabled. The notification channel uses public Broadcast with a random 122-bit topic capability, so it does not require an Auth user or a browser-issued JWT with custom claims. The topic is given to authenticated seats only, and it has no authority over gameplay. Treat topic URLs and payloads as untrusted. Do not add the game tables to the Realtime publication. Keep browser table and RPC permissions revoked. The migration uses Supabase Cron and the built-in database Broadcast function. Check the Cron job history for `fair-room-maintenance` after deployment.

Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` to the project's URL and its browser key in `.env.local`, then build and deploy the frontend with the function. The server receives its standard Supabase URL and service-role key through the Edge runtime. Never put the service-role key into a Vite variable, frontend bundle, or test script. The function's JWT gateway check is disabled because the seat credential is the game's authorization boundary. Use a dedicated Supabase project if other apps require a private-only Realtime configuration.

## Data flow and security

- White creates a room and its seat in a single row insert. Black joins by code in a conditional row update. The code authorizes reserving the available Black seat during the invitation window only.
- The server derives independent 256-bit seat credentials from a domain-separated HMAC of a random client attempt and a server secret. The same attempt can recover the same issued seat after a lost create or join response. Postgres retains their SHA-256 digests. Browsers persist only the seat credential and room ID. Both protected reads and mutations use that credential. A lost browser credential cannot be recovered from a room code. Treat the browser profile as the seat holder.
- The Edge Function validates input before accessing storage and computes legal updates with the existing movement-power referee. A database row lock checks seat, turn, lifecycle, request ID, and version immediately before commit. Move receipts make retries idempotent, including concurrent retries and retries after later moves. Conflicting requests trigger a position refresh. The browser retries an ambiguous move or resignation once with the same ID. Room creation and join reuse the same result for retries from the same pending attempt. Browser attempt state is scoped to a tab and expires after 15 minutes.
- The database emits only a version number on the capability topic. A standalone notice cannot read or mutate a game. Duplicate, obsolete, or oversized version values are ignored or coalesced. Notification-driven fetches are spaced at least 1.5 seconds apart per tab under a flood, Unconfirmed advisory notifications back off to 30 seconds. Recovery polling separately uses exponential backoff with jitter. The database Broadcast hook is best-effort. Its failure cannot roll back a move. Reconnect, foregrounding, a conflicting action, or **Refresh room** fetches the latest version. A silently lost final event on a still-healthy socket may require one of those recovery paths.
- Player snapshots omit the opponent's power fields, original mapping, castling rights, and private check data during play and after the match. Legal destinations and public chess actions can reveal what the rules imply. The board retains repetition counts, clocks, and the latest move. Full move intents remain in server-only receipts and are never transferred on sync. The browser rebuilds from a current filtered board and latest move, so there is no multiplayer move-by-move replay.
- Presence is a UI hint. Reconnecting does not update the database or determine an outcome. Waiting rooms close at 15 minutes, and games with 60 minutes since activation or the last committed ply are abandoned without a winner. The five-minute Cron cadence bounds background cleanup delay. Protected access also resolves overdue rooms. A resignation awards the other seat the win. Terminal rooms and their receipts are deleted after seven days. DB owners can update `public.fair_settings.active_timeout` and `retention` to change deadlines on future transitions.
- Room attempts are bounded by global and per-source minute buckets. The global limit also applies if the gateway source header can be changed. A seat has its own mutation allowance. Quotas remain vulnerable to sustained malicious invocation traffic reaching the Edge gateway. Monitor that usage at the Supabase project level.

## Verification

```sh
npm test
npm run build
npm install --prefix src/multiplayer/.validation --no-package-lock @electric-sql/pglite playwright-core
node src/multiplayer/postgres-test.mjs
node src/multiplayer/deployed-test.mjs
```

Set `SUPABASE_TEST_URL` and `SUPABASE_TEST_KEY` to the disposable project's URL and browser key for the deployed test. The Postgres test executes the migrations and writes actual local PostgreSQL rows in WASM. Its Cron and Realtime hooks are stand-ins. The deployed test is separate and requires real Supabase Realtime and Edge Functions.

The Chromium smoke test uses mocked HTTP and Realtime. After building with a configured browser URL and key, set CHROMIUM_PATH to the browser executable and run `node src/multiplayer/browser-test.mjs`.

For a hosted idle smoke test, enable network recording in two separate browsers or browser profiles. Open a room, allow the initial subscription catch-up to finish, and leave White waiting for 60 seconds. Join as Black and repeat for both browsers. Healthy intervals should show zero new state HTTP requests in each browser and no presence database writes. Realtime socket heartbeat traffic is expected. Record the hosted Cron job separately from room traffic. Disable the socket, play in the other browser, and confirm fallback reconciliation. Re-enable it and verify the catch-up followed by healthy idle. Reload both screens and confirm they restore the correct seats. Publish or omit advisory messages in an isolated test project and confirm version checks and manual reconciliation. Retest explicit resign, expiration, and a normal single-player launch.

## Capacity estimate

For 1,000 completed matches with 60–100 plies:

| Resource | Planning estimate | Free allowance |
| --- | --- | --- |
| Edge invocations | 120k–200k move and opponent-state calls, plus approximately 20k for setup, reconnects, abandoned rooms and retries. Budget 160k–250k including transport overhead. | 500k per month |
| Realtime messages | Roughly 180k–300k for 60k–100k version events and two recipients. Budget 400k with joins, presence churn and reconnections. | 2 million per month |
| Egress | At 8 KiB per full private view, 120k–200k views cost 0.98–1.64 GB. Budget up to 2 GB for player-facing traffic including retries and Realtime payloads. Separately allow about 1.1–2 GB for two compact authoritative reads per ply if metered at 9 KiB each. Project-wide traffic and wire compression require measurement. | 5 GB uncached included |
| Live database data | At an assumed 100 KiB per completed room including receipts and indexes, seven days of completed matches average roughly 24 MB. Budget at least 100 MB including churn, housekeeping and database overhead. Measure table, WAL, and database size under load. | 500 MB database size |
| Realtime peak connections | A 30-minute average match gives about 1.4 active players on monthly average. Shared play times, waiting rooms, test sessions, and multiple tabs determine the peak. Monitor rather than extrapolating a peak from an average. | 200 peak |

The old 1.5-second timer scheduled approximately 40 state calls per minute per tab, or 80 with two players. Each authenticated state call attempted a presence write. The new healthy idle path schedules zero such calls or writes. Ten deterministic random games sampled 958 plies locally. Mean uncompressed JSON was 8,994 bytes per authoritative position and 7,781 bytes per next-player view, before the response envelope and transport overhead. The capacity model assumes ordinary play and needs hosted usage measurements, especially for egress from internal database traffic and peak connections.

Sources: [Supabase billing and included usage](https://supabase.com/docs/guides/platform/billing-on-supabase), [Broadcast delivery](https://supabase.com/docs/guides/realtime/broadcast), [Realtime authorization](https://supabase.com/docs/guides/realtime/authorization).
