# Deployment

Set these variables on the web service:

| Variable               | Value                                                                              |
| ---------------------- | ---------------------------------------------------------------------------------- |
| `DATABASE_URL`         | Target PostgreSQL connection URL.                                                  |
| `APP_URL`              | Public HTTPS origin. Loopback HTTP is allowed for local testing.                   |
| `ORBIT_ADMIN_EMAIL`    | Administrator login email.                                                         |
| `ORBIT_ADMIN_PASSWORD` | Random password of at least 16 characters.                                         |
| `AUTH_DISABLED`        | Leave unset or set to `false`. Local development bypass is rejected in production. |
| `OPENROUTER_API_KEY`   | Optional. Default OpenRouter key for agents without a per-agent override.          |
| `ORBIT_ENCRYPTION_KEY` | Optional until you save per-agent keys. Random 64-character hex master key.        |

Set `OPENROUTER_API_KEY` when you want a deployment-wide OpenRouter default; agents may still store an encrypted override under **Settings → AI model**. Set `ORBIT_ENCRYPTION_KEY` before saving those per-agent credentials. The environment default works without an encryption key because it is never written to PostgreSQL. Deploy the web and worker together so both pick up the same schema; migrations apply automatically. No channel credentials are needed to try an agent out. OAuth and magic links are deferred. Password sessions expire after eight hours; see [Access recovery and key rotation](#access-recovery-and-key-rotation) for lockouts and rotation. `MCP_PRIVATE_HOSTS` (web and worker, comma separated) is needed only for MCP servers on private addresses; others must be public.

Service settings (sources, Dockerfiles, pre-deploy commands, replicas and volumes) live in [`.railway/railway.ts`](../.railway/railway.ts). Railway never reads it during a deploy: change a setting there, then run `railway config plan` and `railway config apply` with the Railway CLI. The file declares every service and volume because an apply deletes the ones it leaves out. Variables stay in the Railway dashboard.

Railway runs `scripts/migrate.ts` as `preDeployCommand` on web and worker, and again at process start (web via `scripts/start-web.ts`, worker before queues). Migrations are transactional, advisory-locked (`pg_advisory_xact_lock(712604)`) and tracked in `orbit_migrations`, so overlapping deploys and restarts stay safe. Local development still uses `bun run db:migrate` against Compose Postgres.

Build the deployment images from the repository root:

```sh
docker build -f docker/web.Dockerfile \
  --build-arg NEXT_PUBLIC_SENTRY_DSN="$NEXT_PUBLIC_SENTRY_DSN" \
  --build-arg NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE="$NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE" \
  -t orbit-web .
docker build -f docker/worker.Dockerfile -t orbit-worker .
```

`NEXT_PUBLIC_SENTRY_DSN` and `NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE` are inlined into the browser bundle at image build. Unset, browser Sentry stays off. Setting them only on the running web container cannot enable capture. Compose forwards them from the host env as web build args. Railway injects matching service variables because the Dockerfile declares those `ARG` names. Server-side Sentry still uses runtime `SENTRY_DSN` on web and worker.

The web image includes the self-hosted fonts, favicon and brand assets. `/health` checks the web process; authenticated pages require a working database. The worker heartbeats queue leases, recovers expired claims, and drains in-flight work on SIGTERM. Set the same `DATABASE_URL`, optional `ORBIT_ENCRYPTION_KEY` and optional `OPENROUTER_API_KEY` on the worker as on the web service.

The Dockerfiles use the base image's trust store for dependency installation.

Production web builds use webpack. The web image installs locked production dependencies in its runtime stage so server instrumentation is available when the standalone server starts.

## Deploying the move to sessions

The release that replaces runs with sessions (migrations from `0066`) converts
stored settings and drops columns. Ship all of it at once, and never let code from
before it run against the new schema.

1. Back up PostgreSQL. This backup is the only way back.
2. Pause every agent that should not start by itself. Practice and Live agents with a
   mission and a model key start their mission soon after the deploy, and that costs
   model budget. Paused agents stay paused and nothing starts for them.
3. Stop the running web and worker services. The first new service to deploy migrates
   the database, while the other would keep running old code until it is replaced.
4. Deploy web and worker from the same commit.

Unfinished tries are marked as stopped and unfinished comparisons as failed. Start them
again if you still need them. Before resuming an agent, check:

- **Abilities**: each kind of work kept how much it may do. What did not go out by itself
  before now asks first. A tool that was blocked only for some kinds of work now waits for
  approval, because one session does all of it.
- **Today → Reminders**: publishing timers and open follow-ups became reminders.
- **Settings → Spending limits**: the mission spends whenever it is awake, not only when
  something arrives.

To roll back, stop both services, restore the backup and deploy the earlier commit.
Redeploying the earlier commit alone leaves it with a schema it cannot use. Anything
sent or received after the backup is then missing from Orbit, so check the providers
before you resume an agent.

## RustFS object storage

Deploy `rustfs/rustfs:1.0.6` with a persistent volume at `/data` and
`RUSTFS_VOLUMES=/data`. Set `RUSTFS_ADDRESS=0.0.0.0:9000`,
`RUSTFS_ACCESS_KEY` and `RUSTFS_SECRET_KEY` to strong deployment credentials.
Use private networking between both application services and RustFS; do not expose the S3
API or admin console publicly without TLS and access controls. The Compose defaults
are for local development only. The console is optional in production.

Configure these server-only variables on the Railway web and worker services:

| Variable               | Purpose                                                                                                    |
| ---------------------- | ---------------------------------------------------------------------------------------------------------- |
| `S3_ENDPOINT`          | RustFS S3 API URL, such as `http://rustfs:9000` on a private network; HTTPS when crossing public networks. |
| `S3_REGION`            | `us-east-1` by default.                                                                                    |
| `S3_BUCKET`            | Private bucket name, e.g. `orbit`.                                                                         |
| `S3_ACCESS_KEY_ID`     | RustFS access key; use a dedicated application identity in production.                                     |
| `S3_SECRET_ACCESS_KEY` | Matching secret, supplied through deployment secrets.                                                      |

From a trusted source checkout with provisioning credentials, run
`bun run storage:setup` once. It creates a private bucket if absent; it does not
change existing bucket policies. Keep anonymous access disabled. The running web
service needs GetObject, PutObject and DeleteObject on `agents/*` and
`knowledge-libraries/*`. The worker needs GetObject on `agents/*/knowledge/*`
and `knowledge-libraries/*`. HeadBucket and CreateBucket are needed only by the
provisioning script. Migrations apply on deploy/start for both services. If overriding
`KNOWLEDGE_EMBEDDING_MODEL`, set the same value on both services and reprocess existing
documents. The configured vector width must be 1536.
Pictures are served through
an authenticated Orbit route with private, non-cacheable responses. Storage secrets
never reach client props, prompts or application logs.

Back up and restore the RustFS data volume alongside PostgreSQL, preserving object
keys. Avoid `docker compose down -v` unless intentionally deleting local data.
Replacement/removal deletes the previous object after committing its new database
reference. Failed deletions produce an audit entry containing the object key for
manual cleanup. A process crash between object upload and database commit can leave
an unreferenced object. Reconcile `agents/*/pictures/*` against `agents.picture_key`
before deleting orphaned pictures. For orphaned documents, check both
`agents/*/knowledge/*` and `knowledge-libraries/*` against
`knowledge_documents.object_key`.

## Runtime telemetry

Observability is optional. The variables, including sample rates and prompt
capture, are listed in [`.env.example`](../.env.example). Unset, the web app and
worker make no exporter network calls.

Create one Sentry project and one Langfuse project for web and worker, with an
optional development Langfuse project. Set `LANGFUSE_PUBLIC_KEY` and
`LANGFUSE_SECRET_KEY` on both services, along with any overrides for
`LANGFUSE_BASE_URL` and `LANGFUSE_CAPTURE_CONTENT`. The worker reports agent
traces and scores, and web reports manual approval decisions. Compose reads
these settings from the root `.env`.

For optional Sentry source map uploads, set `SENTRY_ORG`, `SENTRY_PROJECT`
and `SENTRY_AUTH_TOKEN` in the root `.env` for Compose. For a direct Docker
build with source map uploads, export the values, use `-f docker/web.sentry.Dockerfile`,
and add the following flags to the web build command.

```sh
--build-arg SENTRY_ORG --build-arg SENTRY_PROJECT \
  --secret id=sentry_auth_token,env=SENTRY_AUTH_TOKEN
```

Use `--no-cache` when enabling uploads or rotating the token so the build step
runs with the new secret. Railway builds with `docker/web.Dockerfile`, which
omits the Sentry upload step because Railway's builder rejects secret mounts.
To upload source maps for a Railway deployment, build with BuildKit and deploy
the resulting image.

See [architecture.md](../architecture.md) §12 and the Phase 2 observability
decision for tracing behaviour, redaction and evaluations.

## X

Set the server-only `X_BEARER_TOKEN` on the worker, which runs every X search. For a
local Compose deployment, set it in the root `.env`.

For agent accounts, configure the same `ORBIT_ENCRYPTION_KEY` on web and
worker. Set `X_OAUTH_CLIENT_ID` and `X_OAUTH_CLIENT_SECRET` on both services
for OAuth connection and refresh. Compose reads them from the root `.env`.
Use the web service's public `APP_URL` when registering the callback URI.
See [X agent accounts](x-agent-accounts.md) for setup and for what X allows an
account to reply to.

## Access recovery and key rotation

Login allows ten attempts per fifteen minutes across the whole deployment, so
someone guessing passwords also locks the administrator out. The lock clears by
itself. To clear it at once, run this against the deployment's database:

```sql
delete from login_attempts where identity = 'admin';
```

Changing `ORBIT_ADMIN_PASSWORD` ends every signed-in session, but not API tokens
or connected clients. After a suspected leak, also revoke both under
**Settings**.

To rotate `ORBIT_ENCRYPTION_KEY`, set the new key and move the old one to
`ORBIT_ENCRYPTION_KEY_PREVIOUS` on web and worker in the same deploy. Existing
credentials and browser profiles stay readable, and each is encrypted with the
new key only when it is next saved. Remove the old key once nothing depends on
it: credentials still encrypted with it then have to be entered again, and those
agents sign in to their sites again.

## Agent browsers

The worker image installs Debian's Chromium and sets `BROWSER_EXECUTABLE_PATH`.
Chromium runs with a window, not headless, on an Xvfb display the worker starts
itself when `DISPLAY` is unset.
Each open session costs a few hundred MB of worker memory, so raise
`BROWSER_MAX_SESSIONS` (default 4, which lets three agents browse while an approved action
goes out) only with the worker's memory limit. Signed-in
profiles live encrypted in PostgreSQL under `ORBIT_ENCRYPTION_KEY`. The worker
deletes step screenshots after `BROWSER_SCREENSHOT_RETENTION_DAYS` (default 14);
the text record of each step stays.

Live view and takeover go from the web service to the worker over Railway's
private network. Set `BROWSER_LIVE_PORT` on the worker (it listens on `::`,
which private networking needs) and `WORKER_INTERNAL_URL` on web, for example
`http://${{worker.RAILWAY_PRIVATE_DOMAIN}}:8090`. Never give the worker a public
domain: the port trusts any request carrying a token signed with the shared
encryption key, so both services need the same key. Without these variables
agents still browse; the Browser tab only loses the live view.

Sites see every agent behind the worker's outbound IP. A Railway static outbound
IP keeps that address stable, which avoids repeated sign-in checks; Orbit adds
no per-agent proxies.

## Email

Deploy the worker with `RESEND_API_KEY` for the Resend Receiving API
and outbound sends, then deploy the web service with `RESEND_INBOUND_DOMAIN` and
`RESEND_WEBHOOK_SECRET`. All of these variables are optional for deployments
without email. The API key belongs on the worker only.

In Resend, enable receiving for the `RESEND_INBOUND_DOMAIN` subdomain and verify
its MX record. Verify that same subdomain for outbound mail. Orbit uses the
agent mailbox address as the sender for replies and introductions. If you set
`RESEND_SENDING_DOMAIN` on the worker, it must match the domain of the mailboxes
that send. Create a webhook for `email.received` at
`https://<app-host>/api/webhooks/resend` and use that webhook’s signing secret.
Turn on delivery after the worker and web service are ready. Store credentials as runtime secrets. Old mailbox addresses keep
their original domain if the environment value changes. Keep receiving and sending
configured for those addresses while they are in use.

Enable email for one agent first and set **Abilities → Reply to email** to **Ask me first**. Send a
message and a reply to the displayed address, and check that **Conversations** shows a
single thread with an answer to approve. Turn on other agents afterwards. The tests stub
Resend, so only such a check proves real delivery.

To stop email in an incident, disable webhook delivery in Resend first, then pause the
agents that use it.

## Web research

With a Treg key (`TREG_API_KEY` on web and worker, or one saved for the agent), searches
and page reads go to Treg first and Firecrawl is the backup. That includes a Firecrawl
Local deployment: leave Treg unset to keep queries on your own server. Crawls, and pages
added to Knowledge by link, always use Firecrawl.

`FIRECRAWL_API_ORIGIN` is optional and defaults to `https://api.firecrawl.dev`.
For Firecrawl Local or another custom endpoint, set it to the same trusted
HTTP(S) origin on web and worker. `http://127.0.0.1:3002` works when Firecrawl
Local listens in the worker’s network namespace.

In **Abilities → Web research**, independently enable search, page reads or
crawls. Firecrawl Cloud requires an API key. An encrypted key saved there
takes precedence over the optional `FIRECRAWL_API_KEY` deployment default. If
you set a deployment key, use the same value on web and worker. Compose reads
both optional variables from the root `.env`.

For crawl access, enter an approved public origin or path prefix per line, or
use `*` to approve any public site. Each crawl stays scoped to its seed site
and path. Orbit defaults to 10 pages and depth 1, with maxima of 25 pages and
depth 3, one active crawl and 100 reserved pages per agent per UTC day. A crawl
has a ten-minute polling deadline followed by a bounded cancellation attempt.

Firecrawl Local can read and crawl without a key in public-only serve mode.
Search forwards to Firecrawl Cloud. Set `FIRECRAWL_CLOUD=off` on the Local
process for local-only operation. This also disables the Cloud fallback for
blocked reads, and Orbit reports search as unavailable. [Firecrawl Local documentation](https://docs.firecrawl.dev/quickstarts/firecrawl-local#what-runs-where)

Check **Activity → Older work** for progress, cited pages and cancellation. Orbit
resumes saved jobs after a worker restart. When Firecrawl Local loses an
in-memory job, History records the failure for an operator to review. Import
eligible saved pages from there into a selected shared Knowledge library.
Shared indexing uses the workspace OpenRouter key and private object storage.
