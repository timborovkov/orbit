# Development and testing

Use Bun 1.5.0 (see `.bun-version`). Follow the [README setup](../README.md) for the local PostgreSQL database and application.

## Local development without login

Set these values in `.env`:

```dotenv
AUTH_DISABLED=true
AUTH_LOCAL_ADMIN_EMAIL=local-admin@example.test
APP_URL=http://127.0.0.1:3000
DATABASE_URL=postgres://orbit:orbit_dev@127.0.0.1:5432/orbit
```

Run `bun run db:seed:demo` after migrations for a realistic local workspace (John, Sarah, Maya). Use `--reset` to wipe only demo-owned rows. See [AGENTS.md](../AGENTS.md#demo-seed).

Run `bun run dev` and open the exact `APP_URL`. The guarded launcher binds to `127.0.0.1`; set `PORT` and update `APP_URL` together to change the port. It accepts no server flags. Do not proxy or tunnel this server.

Bypass requires `NODE_ENV=development`, loopback app and database URLs, and an explicit local email. The launcher supplies the internal `ORBIT_LOCAL_DEV_SERVER` marker; do not set it manually. A localhost app URL alone cannot prove that the listener is bound locally. Production startup rejects bypass.

No password or session is used in this mode. The dashboard displays the local identity, validates mutation origins and writes real audit records. Set `AUTH_DISABLED=false` (the default) and restart to restore password login.

## Checks

`main` is development (Railway deploys from it for now); `production` is the
protected release branch via a PR from `main`, where heavy CI runs. Which suites
run where, and how to trigger the heavy path manually, is owned by
[testing policy](testing/README.md).

Fast path (every `main` PR — `Static checks`):

```sh
bun run validate
bun run build
bun run test:unit
```

Validation includes `bun fmt --check`, `bun check`, `bun lint --max-warnings 0`, unused code and React Doctor 100. Application imports use `@/*`; `bun fmt` sorts imports. Fast unit tests live under `tests/unit` and need no database.

Heavy suites (production PRs/pushes, or manual workflow dispatch): Docker image
builds and smoke (`Full validation`), migrated `orbit_test` PostgreSQL suites
(`test:integration`, `test:browser`, `test:knowledge`), and Playwright
(`Playwright E2E`). Prefer GitHub for those unless iterating locally.

```sh
bun run test:queue          # SKIP LOCKED, leases, retries, worker drain against orbit_test
bun run test:integration    # sessions, connectors, policy, delivery and the worker
```

These suites need a migrated `orbit_test` database that you can throw away: they change
workspace-wide settings and delete rows. Unset real provider keys first. Bun loads
`.env` for tests too, and only the Sentry and Langfuse variables are cleared, so a key
such as `OPENROUTER_API_KEY`, `RESEND_API_KEY` or `X_BEARER_TOKEN` can reach the real
service. The integration suite also needs [RustFS and the test bucket](testing/README.md#local-commands). Start the worker locally with `bun run --filter @orbit/worker dev` after migrations; it shares `apps/web/src/lib` modules through `@/*`.

Browser tests use a **disposable `orbit_test` database and truncate its foundation tables**. They do not use the development `orbit` database:

```sh
docker compose exec postgres createdb -U orbit orbit_test
DATABASE_URL=postgres://orbit:orbit_dev@localhost:5432/orbit_test bun run db:migrate
docker compose up -d --wait rustfs
S3_BUCKET=orbit-test bun run storage:setup
bunx playwright install chromium
bun run test:e2e
```

The production-build suite starts the web server and Bun worker together (`scripts/playwright-stack.ts`) so queued work completes. It checks password login, session revocation, throttling, PostgreSQL persistence, controls, themes and accessibility at five viewport widths. A separate OpenRouter environment-default suite starts the built app with `OPENROUTER_API_KEY` and checks where Settings says the key comes from. The development suite checks cookie-free local bypass and audit identity. Screenshots and failure evidence are written to ignored `test-results/`. Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to use an existing Chromium installation.

The profile-picture browser test uses the local Compose RustFS instance, stopping and starting it to verify storage failure handling and durable images. It requires the local-only storage credentials in `.env.example`; it never uses a remote bucket. Do not run PostgreSQL-mutating suites concurrently.
