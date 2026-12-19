# Build Core

Turns a plain-language idea into a complete full-stack website (Next.js + Tailwind + Prisma + PostgreSQL) with AI agents.
This repository is the **studio**: sign-in, billing and tokens, the build pipeline, editor, history, export and deploy helpers.

## Run it locally

```bash
npm install
cp .env.example .env        # fill in at least DATABASE_URL, AUTH_SECRET, AUTH_GOOGLE_ID/SECRET and ONE AI key
npm run db:push             # create the tables
npm run dev                 # http://localhost:3000
```

Database: PostgreSQL by default. For MySQL run `npm run db:mysql` first (the two schemas are kept identical by a test).

## AI providers

All AI calls go through `lib/ai` (Gemini, Claude and GPT behind one interface):

- Set at least one key: `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, or `OPENAI_API_KEY` **and** `OPENAI_MODEL`.
- By default Gemini answers first and Claude/GPT take over automatically when Gemini fails, is busy or out of quota.
  A provider that keeps failing is skipped for a while (circuit breaker); a rejected key is skipped for 10 minutes.
- `AI_ROUTING` chooses the models per agent (see `.env.example`). Open `/api/health/ai` as an admin to test every model.

## Builds run in a worker

`POST /api/orchestrate` only authenticates, reserves the token and puts a job in the database (`BuildJob`). A **worker**
(`npm run worker`, `worker/index.ts`) takes the job, runs the AI pipeline (`lib/build/pipeline.ts`), saves the result and writes
progress events (`BuildEvent`). The browser polls `GET /api/orchestrate/jobs/<id>` and loads the finished project from the history.

- **No time limit and no silent downgrade.** A paid build always writes the full frontend; a frontend part that still fails after
  3 tries fails the build (token refunded) instead of delivering a smaller site. Free builds stay compact (they are a live preview).
- **Crash safe.** A worker sends a heartbeat every 15 s. If it dies, the job is retried once on another worker; if that dies too,
  the build is failed and the token refunded. A worker that lost its job cannot overwrite the new owner's result.
- **Safe to charge.** If no worker has been seen in the last minute, new builds are refused *before* any token is charged.
- **Development:** `npm run dev` starts an in-process worker (set `INLINE_WORKER=0` to use `npm run worker` instead).
- **Production:** deploy the worker as its own service, see `render.yaml` (Render Background Worker). It needs the same
  `DATABASE_URL` and AI keys as the web app. Several workers can run at once.
- `npm run worker:check` verifies that the worker loads and its settings are present (CI runs it with `-- --strict`).

## Every paid build is compiled and run before delivery

After the AI has written a project, the worker sends it to the **build sandbox** (`sandbox/runner.mjs`, see `sandbox/README.md`):
install, Prisma schema check, a temporary PostgreSQL, `db push`, seed, `tsc`, `next build`, and then **every page and GET API
route is opened** (a page that builds but crashes with a 500 is caught here). What fails is turned into `file:line: message`
(`lib/build/error-parser.ts`, written against real tool output) and handed to the **Fixer agent**, which returns only the files
it changed (`lib/build/fixer.ts`; it can never change platform-owned files such as `next.config.mjs`). The project is checked again;
up to 5 repair rounds, with a stronger model from round 3 when `AI_ROUTING` defines `fixer-strong`.

- **A build is only DONE when the last check passed.** Otherwise: the token is refunded, the code is kept as a draft with a failure
  report, and the user is told why. The same applies when the sandbox itself is unavailable (not the code's fault, but nothing
  unverified is delivered).
- **Verification off is visible.** With `VERIFY_SANDBOX=off` (development) a paid build carries a NOT VERIFIED notice. In production
  the worker refuses to start without `VERIFY_SANDBOX` (or an explicit `ALLOW_UNVERIFIED_BUILDS=1`).
- `npm run sandbox:check` verifies your sandbox setup end to end with a sample project. Free builds are not verified (preview only).

## Security gate (Phase 2a)

The sandbox does not only compile the site: it **attacks it while it is running** (`sandbox/probes.mjs`, real requests, not a code scan).
Critical and high findings fail the check and go to the Fixer like a compile error; medium and low are reported.

| Attack | What is sent |
| --- | --- |
| Admin access | admin API routes with no session **and with a forged session cookie** (the middleware only checks that a cookie exists) |
| Login | 14 wrong passwords (must be rate limited, must never create a session) |
| CSRF | data-changing requests that claim to come from another website |
| Open redirect, XSS | `?next=https://evil...` on login/redirect routes; a script payload in URL parameters of every page |
| Data leaks | password hashes in public API answers; `/.env`, `/prisma/schema.prisma` and friends being served |
| Hardening | security headers, request size limit (413), stack traces in errors, CORS |

A probe that cannot judge (the app is down, no such route) is reported as **skipped**, never as passed. Also: a **secret scan** of the
code before the sandbox runs (`lib/build/security/secrets.ts`: keys and tokens written into the code are replaced by environment variables
by the Fixer), and a **dependency audit** (`npm audit` of the pinned packages) judged against `security/audit-allowlist.json`. The gate
(`lib/build/security/gate.ts`) says `blocked: true` with reasons when something high is unresolved; the done event of a build carries it, and
the one-click deploy (Phase 3) must refuse blocked builds. `npm run audit:scaffold` checks the dependencies of all generated sites; CI
runs it every day, because new advisories appear without any code change.

The Fixer can never change the platform's own protections: the scaffold files and the generated `lib/session.ts`, `lib/security.ts` and
`lib/gateway.ts` are refused, so a "fix" cannot weaken `requireAdmin()` or `rateLimit()`.

## User journeys and logged-in attacks (Phase 2b)

Compiling proves nothing about behaviour. After the build passes, the sandbox uses the site **as real users** against its temporary
database (`sandbox/journeys.mjs`): register (also duplicate and weak passwords), who-am-I, log out (really signed out), log in, wrong
password, forgot and reset password (the link works once and expires), admin login, profile edit, site content editing, the catalogue,
checkout and order history, and admin product create / edit / delete. With two signed-in users it also **attacks**: opening another
customer's order (IDOR), changing the price or total in the request, negative quantities, buying more than the stock, making yourself
admin through the profile or registration, and normal users calling admin APIs.

- Request bodies come from the build's own contract (SRS section 6); test data (a product, a password-reset token stored exactly as
  `hashToken()` stores it) is written straight into the temporary database from the build's own `schema.prisma`.
- A critical / high failure fails the check and goes to the Fixer with the request, the answer and the fix (for example "query with
  `where: { id, userId: user.id }`"); medium findings are reported only. Rate limiting (429) is a skip, never a failure.
- The verdict (journeys, security summary, repair rounds) is saved with the build: `GenerationHistory.verification` (JSON). **Run
  `npx prisma db push` once** to add that column.
- Every exported project ships the same tester: `npm run test:journeys` (see `TESTING.md` in the project). It refuses a site that is
  not on the same computer unless `--yes` is given, because it creates test accounts and orders.

The reference shop (`scripts/shop-project.ts`) implements the whole contract correctly, and 8 variants each contain one realistic flaw.
The good shop must pass all 39 checks with nothing skipped; each variant must fail exactly its own check. To run that for real on this
machine (about 3.5 minutes, needs a PostgreSQL server where databases can be created):
`JOURNEY_DATABASE_URL=postgresql://postgres@localhost:5432/postgres npx vitest run tests/journeys-real.test.ts`.
That local harness (`scripts/journey-local.ts`) swaps only the database driver (Prisma's WebAssembly engine, for machines that cannot
download the native engine); CI runs the shop through the real sandbox image with the native engine, `prisma db push` and the seed.

## Quality gates

| Command | What it checks |
| --- | --- |
| `npm run typecheck` | TypeScript, whole studio including tests |
| `npm run lint:ratchet` | ESLint; fails if the error count rises above `.lint-baseline.json` (lower it as you fix things) |
| `npm test` | Unit tests (AI router and adapters with mocked providers, build queue, worker, runner, pipeline, end-to-end build flow with a scripted AI, project assembly, scaffold, schema parity) |
| `npm run audit:scaffold` | Dependencies of every generated website (needs network): fails on a high / critical advisory that is not accepted in `security/audit-allowlist.json` |
| `npm run test:verify` | Slow (about 6 min, needs network): the REAL compiler and repair loop with a scripted AI: a type error, a failure only `next build` sees, a page that crashes at runtime, and a Fixer that does not fix it |
| `JOURNEY_DATABASE_URL=... npx vitest run tests/journeys-real.test.ts` | Slow (about 3.5 min, needs PostgreSQL): the reference shop and its 8 flawed variants, built and run for real, checked by the journey tester |
| `npm run test:build` | Slow (about 1.5 min, needs network): generates a project, installs it, type-checks and runs `next build`, and proves that a type error fails the build |

The queue's SQL is also tested against a real PostgreSQL and a real MySQL in CI (`tests/queue-store.db.test.ts`, 12 workers
claiming at once, owner guards, event keys). To run it locally against a database on this machine:
`QUEUE_DB_TEST=1 DATABASE_URL=postgresql://...@localhost/... npx vitest run tests/queue-store.db.test.ts` (it refuses other hosts).

CI (`.github/workflows/ci.yml`) runs all of these on every push and pull request.

## Generated projects

`lib/project.ts` is the single place that assembles the files of a generated project (ZIP export, GitHub push and the build
sandbox all use it). The scaffold (`lib/scaffold.ts`) pins exact dependency versions and no longer disables type or lint
errors during the build; AI-written files cannot overwrite scaffold-owned files such as `next.config.mjs`, `package.json`
or `middleware.ts`.
