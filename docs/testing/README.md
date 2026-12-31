# Testing

Executable commands live in [package.json](../../package.json). CI results are the
evidence for a particular revision, not a permanent prose inventory.

## Validation policy

Scope verification to the behavior and risk of the change. GitHub Actions owns
repo-wide validation; do not routinely duplicate it locally.

- **Application code, executable scripts, or generated behavior:** run the nearest
  targeted local tests for the behavior changed. Broaden only when the affected
  boundary or a failure justifies it.
- **CI-only changes that do not alter application code or test behavior:** inspect
  workflow syntax, triggers, conditions, and required-check names, then verify the
  affected GitHub run. Do not run local application suites, repo-wide validation,
  or React Doctor merely because workflow YAML is executable configuration.
- **Prose-only docs and agent instructions:** review the diff, changed-file
  formatting, links, and consistency. No application tests or repo-wide checks.
- Run repo-wide local validation or full suites only when explicitly requested,
  or when a concrete investigation requires them; state the reason first. Prefer
  GitHub for broad verification.

### GitHub checks and merge gates

- Commits, pushes, and opening PRs are allowed before CI passes; that is how CI
  runs. Required GitHub checks gate **merging**, not opening a PR.
- Do not merge while required checks are pending or failing, bypass protections,
  or weaken checks to obtain a pass.
- Report targeted checks and GitHub status accurately. Pending checks must be
  called out.
- Fix failures caused by the change, then rerun the affected checks. Report
  unrelated failures separately with evidence.
- GitHub's static gate runs `bun run validate` (`bun fmt`, `bun check`, `bun lint`,
  Knip, React Doctor), `bun run build`, and `bun run test:unit`. React Doctor must
  show score 100 and no issues; an exit without a score is not proof of 100.

## Branch and release CI

```text
PR → main:        Static checks
stacked PR:       Static checks (base is another feature branch)
PR → production:  Static checks + Full validation + PostgreSQL integration + Playwright E2E
production push:  same as production PR
workflow_dispatch CI:  Static checks + Full validation + PostgreSQL integration
workflow_dispatch E2E: Playwright E2E (any branch)
```

- `main` is the development branch. PRs require only `Static checks`: validation,
  React Doctor, web build, and fast unit tests (no database, browsers, Docker image
  builds, or RustFS).
- `production` is the protected release branch. Release through a PR from `main` to
  `production`, where the heavy CI runs. Those PRs require `Static checks`,
  `Full validation` (Docker image builds and container smoke tests),
  `PostgreSQL integration` (migrated `orbit_test`: the integration, browser session and
  knowledge suites), and `Playwright E2E`, with
  resolved review threads.
- Heavy CI jobs also run on production pushes and on manual `CI` workflow
  dispatch. Superseded PR runs are cancelled.
- Browser E2E runs on production PRs/pushes and on manual `E2E` workflow dispatch.
  Playwright stays in the production release path. It never runs on `main` PRs.
- Railway deploys from `main` until an operator switches the source branch (Orbit
  is not live yet). Changing repository branch policy does not change Railway
  configuration.
- A job skipped by an `if:` still satisfies a required check of that name (GitHub
  treats skipped as passing). Do not rename required check names without updating
  branch protection.

### Recommended required checks (manual branch protection)

| Branch       | Required status checks                                                         |
| ------------ | ------------------------------------------------------------------------------ |
| `main`       | `Static checks`                                                                |
| `production` | `Static checks`, `Full validation`, `PostgreSQL integration`, `Playwright E2E` |

Both branches require resolved conversation threads, and neither requires an
up-to-date branch. `main` allows squash merges only. `production` allows merge commits
only: squashing a release would drop the shared history, so later releases would conflict.
Those merge commits never reach `main`, so an up-to-date rule would block every release
after the first.
Do not change branch protection from automation; an operator applies these by hand.

### Stacked PRs

Branch protection covers only `main` and `production`, so a PR based on another feature
branch can merge into it without passing checks. Merge from the bottom up, and enable
auto-merge only on the PR that targets `main`.

After the bottom PR is squash merged, its original commits are not on `main`. Point the
next PR at `main`, then drop them before merging:

```sh
git fetch origin
git rebase --onto origin/main <old-base-branch> <next-branch>
git push --force-with-lease
```

### Job rename note

`PostgreSQL and browser integration` was split into `PostgreSQL integration` (CI)
and `Playwright E2E` (E2E workflow). Replace the old required-check name wherever it
is still configured.

## Local commands

Fast path (matches `Static checks`):

```sh
bun run validate
bun run build
bun run test:unit
```

Heavy suite (matches production-gated CI and E2E):

```sh
# Docker image builds and smoke (Full validation)
docker build -f docker/web.Dockerfile -t orbit-web:ci .
docker build -f docker/worker.Dockerfile -t orbit-worker:ci .

# PostgreSQL integration
docker compose exec postgres createdb -U orbit orbit_test
DATABASE_URL=postgres://orbit:orbit_dev@localhost:5432/orbit_test bun run db:migrate
docker compose up -d --wait rustfs
S3_BUCKET=orbit-test bun run storage:setup
bun run test:integration
bunx playwright install chromium
bun run test:browser
bun run test:knowledge

# Playwright E2E (see docs/development.md for RustFS and disposable DB setup)
bun run test:e2e
```

To run the heavy GitHub jobs without a production PR, use **Actions → CI → Run
workflow** and **Actions → E2E → Run workflow** on the target branch.

Use Bun only. Do not use `pnpm`, `npm`, or `yarn`.

Database suites need a disposable database and an environment without real provider keys.
See [development](../development.md#checks).

## Change-specific verification

These checks apply when the named behavior changes, not to unrelated docs or CI
routing edits.

- Run `bun run test:unit` when auth/env parsing, picture helpers, budgets, lifecycle, policy gateway, in-memory
  queue logic, knowledge chunking/ranking, redaction, observability env validation
  or tracing spans change.
- Run `bun run test:queue` when the durable job queue changes, and
  `bun test tests/sessions.test.ts` when the session engine changes. The other session
  suites are named `tests/session-*.test.ts` after what they cover. All need a migrated
  `orbit_test` database.
- Run `bun run test:integration` when a change crosses those boundaries. It also needs
  RustFS.
- Run `bun test tests/session-x.test.ts tests/x-delivery.test.ts tests/x-reply-review.test.ts`
  for X reads, replies and posts, and `tests/x-dms.test.ts` for direct messages.
  They use fixture answers, so record hosted delivery separately. See
  [X accounts](../x-agent-accounts.md).
- Run `bun run test:evaluation` when saved cases, recorded results or comparisons change.
- Run the [introduction checks](../introductions.md#verify-the-workflow)
  for changes to proposal consent, disclosure, or approval and dispatch
  checks. The PostgreSQL scenarios also run in `test:integration`.
- Run `bun run test:browser` against migrated `orbit_test` when browser session
  guards, profiles or the egress proxy change. It drives real Chromium against
  local fixture sites. It needs the Chromium build that matches `playwright-core`
  (`bunx playwright install chromium`), or set `BROWSER_EXECUTABLE_PATH` to another build,
  and `Xvfb` on Linux without a screen. On a desktop the windows open visibly.
- Run `bun run test:knowledge` when knowledge upload/processing, embeddings,
  hybrid search or `knowledge.search` policy wiring changes (requires migrated
  `orbit_test` with pgvector and RustFS; embeddings may be stubbed).
- For Firecrawl routing, credentials, grants or crawl recovery, run
  `bun test tests/unit/firecrawl.test.ts` and
  `bun test tests/firecrawl-integration.test.ts` against migrated `orbit_test`.
  After a production build, run
  `bunx playwright test --config playwright.openrouter-env.config.ts tests/web-research.spec.ts`
  for Settings, Activity and shared Knowledge import.
- Run `bun run test:e2e` after a production build when UI flows, auth sessions,
  accessibility, or profile-picture storage change (requires `orbit_test` and
  RustFS for picture tests).
