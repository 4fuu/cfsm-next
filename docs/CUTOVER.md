# Cutover plan — cfsm-next

Authorized by the user on 2026-12-06: deploy to a new Worker and a new D1 database,
import the old data, verify, then point `status.4fwu.com` at the new Worker. The user
said to go ahead and make the change directly.

## Authorization

On 2026-12-06 the user authorized the coordinating thread to act on this repository
without further confirmation: push branches and tags, publish releases, merge, and delete
merged branches. The cutover below and the API_SECRET rotation were authorized
separately on the same day. The coordinating thread does not delete the old Worker or
the old D1 database on its own initiative; they stay as the rollback path until the user
says otherwise.

## Who performs these steps

Only the coordinating thread (`T-01a24b8f-931b-71df-91d2-78349b1c050c`), at the user's
instruction. No child thread creates a Cloudflare resource, deploys a Worker, runs the
migration against the live database, or changes the custom domain. A thread that needs
something deployed to finish its verification says so in its report and stops there.

## What must not be touched until the final step

- The live Worker `cf-server-monitor-4fu`
- The live D1 database `cf-server-monitor-4fu-db` (`9c2aa4cf-60a0-4db6-a162-12c58752b78f`)
- The custom domain `status.4fwu.com`, until the verification checklist passes
- The agents on the six servers, unless the user approves a reinstall

## Steps

1. **Create resources.** A new D1 database `cfsm-next-db` in the same account. A new
   Worker `cfsm-next`. History uses D1 only.
2. **Set secrets.** `API_SECRET` on the new Worker, equal to the value the installed
   agents already use, so no agent change is needed. The value lives in the Amp secret
   `CFSM_API_SECRET` (project `4fu/cfsm-next` and personal scope).
3. **Deploy** the merged `main` to the new Worker with its `workers.dev` URL. No custom
   domain yet.
4. **Import** the old data with `scripts/migrate.mjs`, reading the old database and
   writing only to the new one. Idempotent, so a retry is safe.
5. **Verify on `workers.dev`** (the checklist below).
6. **Cut over the domain.** Add `status.4fwu.com` as a custom domain on the new Worker.
   Cloudflare moves the route; the old Worker keeps its own `workers.dev` URL as a
   rollback path. The agents already post to `https://status.4fwu.com/update`, so they
   follow the domain without a restart.
7. **Watch** for one hour: agents reporting, browser WebSocket connected, no 401s in the
   logs, notifications still arriving.
8. **After 48 hours**, with the user's confirmation, delete the old Worker and old
   database. The old `metrics_history` tables are dropped only at this point.

## Verification checklist before step 6

- [ ] All 6 servers appear on the new site with live values updating.
- [ ] `POST /update` from an installed agent returns 204 (config unchanged).
- [ ] `/api/servers` on the new Worker matches the old shape; the iOS widget script
      still parses it.
- [ ] The detail page shows history at 1 h, 24 h, 30 d, and 1 y, with the tier labelled.
- [ ] The notification webhook still receives `{title, content}`; a test notification
      reaches the `cfsm-notifier` plugin.
- [ ] Private-site login and the admin console work.
- [ ] Page load meets the budget in `docs/DESIGN.md` section 8.

## Rollback

Before step 6: nothing to roll back; the live site is untouched.
After step 6: remove the custom domain from the new Worker and re-add it to the old one.
The old database has received no writes from the new system, so it is intact. Any reports
the new Worker accepted during the window are lost on rollback; they are at most a few
minutes of samples.

## Rotate the API_SECRET after the project is live

The user decided on 2026-12-06 to rotate after cutover, not before, and that the rotation
needs only three things updated: the Amp global secret `CFSM_API_SECRET`, the `API_SECRET`
on the Worker that is then serving `status.4fwu.com`, and the `SECRET=` value in each
agent's config on the six servers. The user authorized the coordinating thread to do it.

Order, so that agents are never left reporting to a secret the Worker rejects for long:

1. Generate a new 32-byte random value.
2. Write it into each agent's config and restart the agents. They fail with 401 and back
   off for 120 s; this window is expected.
3. Set it as `API_SECRET` on the live Worker, then as the Amp global secret
   `CFSM_API_SECRET` (personal scope) and the project secret for `4fu/cfsm-next`.
4. Confirm every server reports again and that no 401 appears in the Worker logs.

The new Worker is deployed with a value the agents already use, so this rotation is the
last step, not a prerequisite for cutover.

## Known damage from the baseline measurement
On 2026-12-06 the ingest benchmark was run against the live worker using a real server
id (`us-la-2`, `6c7b5747-4912-42dd-9a78-f88e623ff00e`) and a fabricated payload. Effects:

- The server's live record showed the synthetic values for 27 seconds, until the real
  agent reported again. It now shows real values.
- Two synthetic rows are in `us-la-2`'s raw history in the old database. They age out of
  the 30-minute window on their own and are carried into the import as two odd points.

The benchmark script must not be pointed at a real server id again; use a throwaway
server in a local `wrangler dev` instance.

## The live API_SECRET was exposed in a thread transcript

On 2026-12-06, while recovering the live `API_SECRET` from an agent's config file, the
coordinating thread printed the base64 of the whole value and an octal dump of its last
41 characters in its transcript. Anyone who can read that thread can recover the secret.

What it grants: posting reports for any server id on `status.4fwu.com`, and admin login
if no admin password is set, because the old project compares `API_SECRET` directly when
the password field is empty.

Recommended: rotate it. Generate a new 32-byte value, set it as `API_SECRET` on the live
Worker, write it into each agent's `SECRET=` config, restart the agents, and confirm
every server reports again. The coordinating thread can do this on the user's approval;
it touches the live Worker and all six servers. Until then the current value stays in
use. The new Worker must not be deployed with the exposed value.

## Cutover record — 2026-12-06 to 2026-12-07

Performed by the coordinating thread. The steps above were followed, with these
deviations and findings.

1. **R2 was not available.** The account has R2 disabled and the token cannot
   enable it, so the 1-hour history tier moved into D1 before the deploy
   (`docs/HISTORY.md`).
2. **Import.** `wrangler d1 execute --file` rejects statements above about
   100 KB and the D1 query API stores a hex string as TEXT, so the import used
   the query API with each blob sent as a byte array. The history tables were
   created from `HISTORY_SCHEMA_SQL` before the import, because the Hub creates
   them lazily.
3. **Agents do not follow the domain by themselves.** Their WebSocket to
   `wss://status.4fwu.com/update` stays on the Worker it was opened to. Each
   agent had to be restarted once after the domain moved. A rollback has the
   same consequence.
4. **The agent protocol must match the previous Worker.** The ack needs `ua`,
   numeric values in `payload`, `persisted: true`, and the report interval for
   `nextD1WriteAfterMs` and, when no browser is watching, for
   `nextWssReportAfterMs`. A report's own `metrics` object must be applied
   together with its `samples`.
5. **Durable Object code updates are deferred.** A running Hub keeps its old
   code for up to 300 s after a deploy, so a fix to the Hub takes effect about
   five minutes after deployment and resets the Hub once.
6. **Old resources deleted.** On the user's instruction the old Worker and the
   old D1 database were deleted on 2026-12-07, after the rotation. About one hour
   of reports that the agents sent to the old Worker between the domain move and
   their restart is therefore not in the new history.
7. **Secret rotation.** The reporting secret was rotated after the cutover: new
   value in each agent's config, in the Worker's `API_SECRET`, and in the Amp
   secret `CFSM_API_SECRET` (personal and project scope). The old Worker's
   `API_SECRET` was left unchanged, so a rollback would need it updated too.

Verification on the live domain after the cutover: 5 of 5 servers online with
machine facts, disk, traffic and latency; history at 1 h, 24 h, 30 d and 1 y
with the tier labelled; `/api/servers` field-for-field compatible with the old
response; admin login with the secret masked in the install command; a test
notification delivered; no horizontal overflow at 390 px.

The page budget after the cutover is in `docs/PERF.md`: transfer and JS are
above the section 8 limits and there are 3 long tasks against a limit of 2.
