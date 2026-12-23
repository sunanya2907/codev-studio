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

| Setting | Default | Meaning |
| --- | --- | --- |
| `GEMINI_MAX_OUTPUT_TOKENS` | `32768` | Most tokens one AI answer may write (default 32768). Gemini 3.8 Flash allows up to 65536; set 65536 so big frontend parts are not cut off. |
| `ANTHROPIC_MAX_OUTPUT_TOKENS` / `OPENAI_MAX_OUTPUT_TOKENS` | `32768` | The same limit for Claude and GPT answers. |

A call that asks for its own smaller limit (for example the demo data) keeps it; a value that is not a number is ignored.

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
  report, and the user is told why. The same applies when the sandbox itself is unavailable or cannot download Prisma's engines
  (not the code's fault, so the Fixer is not asked, but nothing unverified is delivered).
- **Verification off is visible.** With `VERIFY_SANDBOX=off` (development) a paid build carries a NOT VERIFIED notice. In production
  the worker refuses to start without `VERIFY_SANDBOX` (or an explicit `ALLOW_UNVERIFIED_BUILDS=1`).
- `npm run sandbox:check` verifies your sandbox setup end to end with a complete sample shop (database, user journeys, browser) and
  says how many browser checks passed or were skipped, and why. Free builds are not verified (preview only).

### Live build progress

The editor's progress panel (`components/BuildProgress.tsx`, logic in `lib/build-progress.ts`) shows every stage from the moment
Build is pressed until the build is completely finished or stops: Agent 1 SRS, Agent 4 Database, Agent 3 Backend, Agent 2 Frontend,
**Checking your site** (installing packages, database, type check, compiling, starting the site, user journeys, browser tests and
security tests, each with its own status and time), **Repairs** (only when a check finds problems: the number of problems of each
round and how many files the Fixer changed), then the missing pages, the QA & security report and the pseudocode & flowchart (the
browser runs these itself after the build is saved). Each stage shows Waiting, Working (with its seconds), Done or Failed.

- One line always says what is happening right now, for example "Agent 5 is fixing 25 problems (round 2)...". The bar moves within
  each stage's share while it works and reaches 100% only when everything is finished. A short activity list shows the latest
  events with their times, and the panel shows the elapsed time next to the build's limit (`BUILD_MAX_MINUTES`, 40 by default).
- After 60 seconds without news the panel says the step is still running. After 3 minutes without a heartbeat from the worker it
  says the build server is not answering (the job is then retried automatically, or the tokens are returned).
- A page opened in the middle of a build, or another device, rebuilds the same panel from the build's stored events: every event
  of a job poll carries `ago` (how long ago it was written) and the poll carries `beatAgoMs` (time since the worker's heartbeat).
- The worker prints one `STAGE` line per stage change (`lib/build/stage-log.ts`), so the terminal shows the same progress:
  `STAGE {"buildId":"…","stage":"check:compile","step":"build","status":"done","round":1,"seconds":118}`. Stages: `build`,
  `agent:<spec|frontend|backend|database>`, `check` (one round, with its `problems`), `check:<group>` (the groups are in
  `lib/build/check-steps.ts`) and `repair`.
- The sandbox reports each step while it runs. The local sandbox prints `[runner] STEP {...}` lines; on Cloud Run the runner writes a
  small progress file next to the job's files (`RUNNER_PROGRESS_URI`, set by the worker and deleted with the job's other files; a few
  extra Cloud Storage requests per check, well under $0.001 a build). An older Cloud Run image works as before, and its steps appear
  when each check round ends: rebuild the image with the two commands in `sandbox/README.md` to see them live.

### Cut-off answers, small Fixer requests and scope

- **A cut-off file is never kept.** When an AI answer stops at the output limit (`GEMINI_MAX_OUTPUT_TOKENS`, see AI providers), its
  last file is unfinished. `lib/build/truncation.ts` keeps the complete files, drops the cut one and asks for the rest in a follow-up
  request (frontend parts up to 3 follow-ups, backend 2, the free preview 1). The quality repair, the Fixer and the page completion
  drop a cut-off file the same way. Worker log: `FRONTEND PART CUT`, `ANSWER CUT`, `FIXER ANSWER CUT` (which file was dropped).
- **The Fixer works at the root, in small requests** (`planFixes` in `lib/build/fixer.ts`): errors that come from one shared file (a
  missing or broken component, helper or types file) are fixed first, in one request for that file; the other errors follow by
  file, at most 3 files and 4 requests per repair round (the rest waits for the next round). A later request never overwrites a file
  an earlier request of the same round fixed. Worker log: `FIXER PLAN`, `FIXER SKIPPED`.
- **Stop early to save money** (`NO_PROGRESS_LIMIT` in `lib/build/verify-loop.ts`). Progress = the check got further (more steps
  passed) or found fewer errors. "Fewer errors" counts EVERY error of the check (`parseReportAll` in `lib/build/error-parser.ts`),
  not only the 25 (`MAX_ERRORS`) that go to the Fixer: with the cut list, 60 -> 40 -> 30 type errors read "25 -> 25 -> 25" and a
  build whose repairs were working was stopped (the Sunrise Bakery build of 23 December). The log line `FIXER` shows `errors` (all)
  and `sent` (to the Fixer). The lines `CHECK ERRORS` (each full check) and `EARLY ERRORS` / `EARLY ERRORS LEFT`
  (the quick type check) show the total and the first 12 errors with file, line, code and message, so the worker window says what
  failed (send those lines when a build fails). When the repairs really are stuck, the build first asks the person (see "The agents ask you"). After one repair round without progress the Fixer tries another way (it rewrites the failing files
  cleanly instead of patching them: `FIXER STRATEGY` in the log); after a second one the build stops, is saved as a draft and refunded
  instead of using every round until the time limit (`BUILD STOPPED EARLY`, with the errors per check). The `FIXER` line shows the
  errors before and after.
- **Honest QA reports** (`lib/qa-review.ts`). Every report starts with what the automatic check of THIS build really did, written
  by code from its verification record, or with **Not verified**; the AI reviewer is told it only read the code, and ticked
  checkboxes or check-mark emojis in its answer become plain bullets. A failed build's report starts with "Not verified". The editor
  never shows a made-up checklist (`QA_BEFORE_FIRST_BUILD`, `QA_NOT_READY`).
- **Build what was asked.** The contract agent gets `SCOPE_RULE` (`lib/agents.ts`): what the idea asks for, the essentials and what its
  industry template requires, no optional extras nobody asked for. Worker log: `BUILD SCOPE` (the industry, and where each
  integration block came from).

### Early type check (before the full check)

Right after the agents, before the sandbox's first check, the worker type-checks the new code itself (`lib/build/early-check.ts`), the
way the sandbox's `typecheck` step does it: the schema guard, `prisma generate --no-engine` into a work folder, then `tsc --noEmit`
with the project's own settings, against the exact package versions a generated site installs. Each part with errors is repaired at
once with small Fixer requests, in the order database, backend, frontend, and checked again after each part: a repair is kept only when
the check got further or found fewer errors, otherwise the code from before it goes on. A wrong import or Prisma field then costs
seconds and one small request instead of a sandbox round of several minutes, so the full check should find few errors or none. (The
agents themselves are unchanged: the check runs once they are all done.)

- **Set it up once per machine:** `npm run early-check:prepare` installs the generated sites' packages (`PINNED_VERSIONS`, about
  550 MB) into the package cache and checks a test project with one deliberate error. Run it again when the pinned versions change,
  and restart `npm run worker` afterwards. Without the cache the worker logs `EARLY CHECK OFF: <why>` and the sandbox's first round
  does the type check, as before.
- **It never breaks a build.** No cache, a crash, a timeout, an unusual schema, the AI being unavailable or less than 12 minutes left:
  the build goes on with the best code proven so far. Free builds and servers without a sandbox (`VERIFY_SANDBOX=off`) skip it.
- **Safe in the worker.** The code is AI-written and the worker holds the studio's keys, so the schema passes the sandbox's guard and a
  stricter one before Prisma reads it (a Prisma generator runs a command), the tools get only a safe environment (never
  `DATABASE_URL` or the AI keys), nothing is written outside the work folder or into `node_modules`, and `tsc` only reads the code.
- **Memory:** one check at a time per worker; a typical check used about 300 MB and 10 seconds (a project of 40 pages and routes). `tsc` may use up to `EARLY_CHECK_MEMORY_MB`. On a
  worker with little memory (a 512 MB instance, for example) leave it off: set `EARLY_CHECK=off`, or do not prepare the cache there.
- **Hosts that keep only the project folder** (Render and similar): set `EARLY_CHECK_DIR=.early-check` and add
  `npm run early-check:prepare` to the worker's build command.
- **Cost:** the early repairs are ordinary Fixer calls, so `/admin/costs` counts them with the repairs (`build/fixer`).
- **What you see:** the progress panel shows "Quick type check" as the first step of "Checking your site" ("Agent 5 is fixing 3
  problems in the backend before the full check..."). Worker log: `EARLY CHECK` (before and after), `EARLY FIX` (each part's
  repair, kept or not), and the `STAGE` lines `early`, `early:check` and `early:repair`.

| Setting | Default | What it does |
| --- | --- | --- |
| `EARLY_CHECK` | on once the cache is prepared | `off` switches the early type check off. |
| `EARLY_CHECK_DIR` | `~/.build-core/early-check` | Where the package cache and the work folders are. |
| `EARLY_CHECK_MEMORY_MB` | `1536` | Most memory `tsc` may use for one check. |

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

## Real browser checks (Phase 2b-2)

The HTTP journeys prove the API; they cannot see a login page nobody can leave or a cart that forgets its items. So after them a **real
headless Chromium** uses the running site like a person (`sandbox/browser.mjs`), before the anonymous attacks:

| Area | What is checked | Severity |
| --- | --- | --- |
| Auth pages | Back, Close (X) and Esc each leave /login, /register, /forgot-password, /reset-password and /admin/login | high |
| Cart | "Add to cart" on the list, the product page and the home page; the badge counts up; /cart lists every item with the right quantity; plus, minus and Remove work; the cart survives navigation and a reload | high |
| Checkout | a visitor is sent to /login and keeps the cart; the login form works; the cart is still full when the server refuses the order; a real order reaches the database, and only then is the cart empty | high |
| Dialogs | X, Esc and a click on the backdrop close them, and the page scrolls again | medium |
| Every page | no "Application error" screen (high), no uncaught errors | medium |

- **Markers, not wording.** The prompts ask for `data-cart-add`, `data-cart-count`, `data-cart-line`, `data-cart-qty`, `data-cart-remove`,
  `data-checkout-submit` and `data-close`. The browser looks for these first and falls back to roles and text. A check that failed after
  using the fallback is only "medium" and says so: a different wording never costs a repair round or a refund.
- High failures go to the Fixer with the page, its layouts and the components they use. What cannot be judged is **skipped with a
  reason**, never passed. The browser gets 90 seconds at most and can open nothing but the site under test.
- **`BROWSER_ENFORCE`** (environment of the worker, default `1`). With `0` browser failures are recorded and shown in the verdict, but never
  fail the check or block the build. Use `0` for the first real builds, read the results, then switch to `1`.
- The gate: with a database and a runner that has Chromium, a report without browser results is not proof. Older images are not blocked.
- The verdict is saved in `GenerationHistory.verification`. Screenshots of failed checks (at most 6, about 400 KB together) are saved **only
  with failed drafts**, never with a finished build.

The reference shop has real pages (`scripts/shop-pages.ts`) and 6 variants with one page flaw each; the good shop must pass all 35 checks and
each variant must fail exactly its own. Two more correct shops guard against false alarms and must pass everything too: one with other words
and no markers, and one with other design choices (buttons that only show under the mouse, a cart drawer, sizes, a confirm dialog,
recommendations in the cart, a login form that appears late). To run that on this machine (Windows, macOS or Linux) you need a PostgreSQL server where databases can
be created (**never the studio's own database**) and the pinned browser in a folder outside of this repository:

```bash
npm install --prefix <folder> playwright-core@1.66.1
PLAYWRIGHT_BROWSERS_PATH=<folder>/browsers node <folder>/node_modules/playwright-core/cli.js install --only-shell chromium
JOURNEY_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/postgres RUNNER_PLAYWRIGHT=<folder> RUNNER_BROWSERS_PATH=<folder>/browsers \
  npx vitest run tests/browser-real.test.ts
```

`JOURNEY_WORKDIR` chooses where the shops are built (default: the system's temp folder); finished builds are kept there and reused. With
`VERIFY_SANDBOX=local`, set `RUNNER_PLAYWRIGHT` and `RUNNER_BROWSERS_PATH` for the worker, or the browser step is skipped.

Two more settings for local checks (the sandbox image and CI always use the pinned browser):

- **`RUNNER_BROWSER_CHANNEL`** = `msedge` or `chrome`: use the Edge or Chrome installed on this machine. `RUNNER_PLAYWRIGHT` is still
  needed, `RUNNER_BROWSERS_PATH` is not. Recommended on Windows: the downloaded browser is not signed, so a virus scanner can slow down
  every start of it (then 90 seconds are not enough for all checks), and Smart App Control can block it.
- **`RUNNER_NPM_CACHE`** = a folder: keeps the downloaded packages between checks. Without it every check downloads them again.

## Version history (Phase 3)

Every saved state of a build is a numbered version (table `BuildVersion`; run `npx prisma db push` once after updating). Paid
plans see a **Versions** button in the editor: the list of versions, **What changed** (a line-by-line diff of every file against the
version before), **Restore** any saved version (this adds a new version, so nothing is ever lost) and **Undo**.

- **A customization is checked before it is saved.** Editing the frontend, backend or database creates a *Checking* version and a
  worker job (`VERIFY_VERSION`) that installs, builds, runs and repairs the site exactly like a new build. If it passes, the repaired
  code is saved and becomes the current version. If it fails, the saved build is left untouched, the version is marked *Not saved*
  with the reason, and the customization's token is returned. Only one change can be checked at a time per build.
- Edits to the spec, QA report and flowcharts are saved straight away (there is no code to check).
- If no worker is running, a checked customization is refused (and refunded) rather than saved unchecked.

| Setting | Default | Meaning |
| --- | --- | --- |
| `CHECK_CUSTOMIZATIONS` | on in production; in development only when `VERIFY_SANDBOX` is set and not `off` | `1` forces the check on, `0` turns it off (changes are then saved straight away, as before) |
| `MAX_VERSIONS_PER_BUILD` | `50` | Older versions beyond this are deleted (never version 1, never one being checked) |
| `VERSION_CHECK_MAX_MINUTES` | `30` | A check that runs longer is stopped, not saved, and refunded |

Manual checklist: customize a frontend → the header shows "Checking your change…" with progress → the Versions panel shows the new
version as *Checking*, then *Current · Verified*; break the code on purpose in a customization → *Not saved*, tokens back, the editor
still shows the old code; Restore v1 → the editor shows the original; Undo → back to the version before.

## Integration blocks (Phase 3)

Generated websites get ready-made, tested building blocks instead of AI-written code for the things that must never be wrong:

| Block | What the site gets | Picked when the idea mentions |
| --- | --- | --- |
| Payments | Razorpay (UPI, cards, netbanking) and Stripe, signed webhooks, a PayButton, a Payment table | paying, checkout, a shop or cart, donations, subscriptions ... (every shop) |
| Notifications | a bell with unread count, `notify()` / `notifyAdmins()`, escaped email templates | notifications, reminders, orders, bookings, appointments |
| File uploads | uploads checked by their real bytes (no disguised programs, SVG or macros), size and quota limits, owner-only download | uploads, documents, resumes, prescriptions, KYC |
| Maps | a map of the address with "Get directions", no API key | location, directions, clinic, restaurant, salon, school ... |
| Sign in with Google | OAuth with PKCE, signed one-time state, Google's ID token verified, accounts linked by verified email | Google login, social login, OAuth |

How it works (`lib/blocks/`): the block files live in `blocks/<block>/` as real files of a generated site and are copied into
`lib/blocks/sources.ts` by `node scripts/sync-blocks.mjs` (a test fails when they drift apart). The build writes the selected blocks'
files and Prisma models into the project by code, each agent is told how to use them, the Fixer may not change them (except
`lib/payment-hooks.ts`, which says what a paid payment does to the site's own records), and plain-code checks report when the AI did
not use a block it was given. A payment is marked PAID only after a provider check (signature, webhook or a direct question to the
provider), once, and only if the amount and currency match. Customizations and the page-completion pass keep the blocks in place.

The studio needs no new setting. The site owner's settings (Razorpay, Stripe and Google keys, webhook secrets, upload limits) are
explained in the project's own `INTEGRATIONS.md` and `.env.example`.

Tests: `tests/blocks-run.test.ts` runs the blocks' real route handlers (Razorpay and Stripe simulated at the network, Google tokens
signed locally, an in-memory database) and type-checks every block file; `tests/blocks.test.ts` covers selection, injection, the
schema additions, the agents' rules and the Fixer lock; `npm run test:build` also builds a complete project with every block.

Manual checklist (once, with test keys): build a shop -> on /orders/<id> "Pay now" opens Razorpay's test window -> pay with a test
UPI id -> the order shows PAID; send the same Razorpay webhook twice from the dashboard -> still one PAID order; build a site with
"login with Google" -> set GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET on the exported site -> "Continue with Google" signs you in.

## Design system and pictures (Phase 3)

Every generated website now shares one design system (`lib/design/`) instead of a fixed dark look:

- **A colour theme chosen for the idea** (clinic -> ocean, school -> royal blue, salon -> rose, farm -> forest, food and shops ->
  saffron, portfolio -> slate, "dark" / gaming -> midnight, otherwise indigo). The theme is one file in the project, `app/theme.css`;
  Tailwind's colours (`bg-primary`, `text-foreground`, `bg-surface`, `text-muted-foreground`, `border-border` ...) point to it, so the
  whole site follows. Every theme meets WCAG AA contrast (checked in `tests/design.test.ts`). The owner can ask for another theme in a
  customization (the AI then names one of the eight themes).
- **Ready-made components** (`blocks/design/components/ui/`): Button / ButtonLink, Card, Field + Input / Textarea / Select (labels and
  errors wired for screen readers), Badge, Alert, Modal (X, Esc, backdrop, scroll lock, focus), Container / Section / PageHeader,
  Spinner / EmptyState / Skeleton, SmartImage. The agents are told to use them; the Fixer may not change them; pages full of fixed
  colours are reported to the repair pass.
- **Pictures for every image slot** (hero, about, contact, gallery1-6) in `lib/site-images.ts`: free stock photos found when the site
  is built, each with the credit Pexels / Unsplash ask for, or, without a photo, a picture generated in the site's colours. The
  owner's own images (admin uploads) always win. There is never a broken or empty image.
- The Live Preview uses the same Tailwind colours and the site's theme, so it looks like the exported site.

| Setting (studio worker) | Default | Meaning |
| --- | --- | --- |
| `PEXELS_API_KEY` | not set | Free key from https://www.pexels.com/api/ : stock photos for generated sites (used first) |
| `UNSPLASH_ACCESS_KEY` | not set | Free key from https://unsplash.com/developers : used when there is no Pexels key |

Without either key, sites get the generated pictures. Both keys are free (Pexels: 200 requests per hour; a build uses up to 6 plus
one short AI call for the search words). The key is used only by the worker and never reaches a generated site.

Manual checklist: build "a mithai shop in Jaipur" -> warm saffron colours, a hero photo with a small "Photo: ... / Pexels" credit
(with a key) or a soft generated picture (without); upload a hero image on /admin/content -> it replaces the stock photo, without a
credit; customize "use the forest theme" -> the whole site turns green.

## Industry templates (Phase 3)

For eight kinds of website, every build follows a template of what a complete site of that kind has (`lib/industries.ts`):

| Template | Picked for | Always gets |
| --- | --- | --- |
| Clinic | clinic, hospital, doctor, dentist, diagnostics ... | doctors with specialties, availability, appointment booking without double booking, the clinic's map and timings |
| School / coaching | school, college, coaching, courses, admissions ... | courses with seats, enrolment with a capacity check, notices, admission inquiries, teachers |
| Bookings | salon, spa, yoga or gym classes, turf, consultations, rentals ... | services with duration and price, business hours, free-time search, bookings without overlaps, optional advance payment |
| Shop | shop, store, products, cart, grocery ... | categories, filters and search, reviews from real buyers, order status updates, refund and shipping pages, a grievance officer block, the price break-up at checkout |
| Delivery / fleet tracking (4c) | fleet, vehicles, trucks, GPS, courier, delivery drivers, geofences ... | live map, devices with hashed keys, route history, geofence and speed alerts, a phone tracker page, time-limited share links for customers, location retention |
| Portfolio | portfolio, photographer, designer, agency ... | projects with galleries, testimonials, services, a protected contact form |
| SaaS dashboard | SaaS, CRM, project or task management, inventory management ... | workspaces, team roles and invitations, strict per-team data separation, activity log, dashboard charts |
| Local business (4c) | restaurant, café, bakery, sweet shop, tiffin, tailor, repair, plumber, electrician, laundry ... | menu or price list by category (veg / non-veg marks for food), gallery, testimonials, a protected enquiry form, WhatsApp / call / directions, "Open now", weekly hours, Google business data |

Each template gives every agent the standard data model, API, pages, home-page sections and business rules, switches on the
integration blocks it needs (for example maps and notifications for a clinic), and is checked by code: when the contract misses a
required entity, endpoint or page, the contract agent gets one more try naming exactly what is missing (paid builds), and missing
pages are written by the page-completion pass. Customizations keep the template's rules. Shops and clinics build on the existing
commerce and healthcare rules. An idea that fits none of them is built as before.

### Industry packs (Phase 4c)

- **Local business pack** and the **business-info block** (`blocks/business-info/`, written by code, never by the AI): a Call /
  WhatsApp / Directions bar at the bottom of the phone screen, "Open now · closes 9:00 pm" in India time (late nights past midnight
  work), the weekly hours with an admin editor, and schema.org business data (escaped so no setting can break the page) so Google
  search and Maps show the name, address, phone and hours. Clinics get the block too. "A tailoring shop" is a local business; a shop
  that sells online (cart, checkout, products, delivery) stays a shop.
- **Delivery / fleet tracking pack** on top of the GPS rules: required devices, live map, history, geofences, alerts, the phone
  tracker and share links (hashed, at most 24 hours, one device, revocable). A "fitness tracker" is not a fleet.
- **Schools:** children's data under India's DPDP Act (section 9) and DPDP Rules 2025 (rule 10): date of birth, the guardian's
  details and consent for students under 18, checked by the server, and no analytics or advertising scripts.
- **Clinics:** India's Telemedicine Practice Guidelines 2020: the doctor's qualification and registration number on the doctor's
  page and every prescription, consent for video consultations, prescriptions to a pharmacy only with the patient's consent.
- "Appointment" alone no longer makes an idea medical: salons and consultants get the bookings template without doctor / patient
  rules.
- **`docs/COMPLIANCE.md`**: the legal checklist of the site's kind of business (see Project documents).

## India pack (Phase 4a)

A website for India (the idea names India, rupees, GST, UPI, an Indian city or state ...) gets the India pack (`lib/india-pack.ts`):
files written by code and tested in the studio, which the AI only uses, and rules for every agent (`INDIA_RULES`). The AI never
writes or changes these files: they are put back after every change, and the Fixer may not edit them.

| File in the website | What it does |
| --- | --- |
| `lib/india.ts` | money as whole paise shown as ₹1,23,456.00, checks for PIN codes, mobile numbers, GSTIN (with its check character) and PAN, the 36 states and union territories with their GST codes, CGST + SGST or IGST exact to the paisa, dates in IST |
| `lib/upi.ts`, `lib/qr.ts`, `components/UpiQr.tsx` | a "pay with any UPI app" link and its QR code, drawn in the browser (no package, no outside service) |
| `lib/invoice.ts` | GST tax invoices: a number series per financial year, GSTIN, HSN/SAC, place of supply, the tax lines, the amount in words (lakh, crore), a printable page ("Save as PDF") |
| `app/privacy/dpdp.ts` | the DPDP Act 2023 privacy notice and consent texts (purpose, contact, grievance officer, withdrawing consent) |

What the pack does not do: a UPI link or QR code is not proof of payment (an order is paid only when the payment gateway confirms
it, or when the owner has seen the money arrive and marks it paid by hand); the GSTIN and PAN checks catch typing mistakes but do
not prove that a number is registered; the privacy texts are a starting template, not legal advice, so the site owner should have
them checked. There are no settings. A website made before the pack keeps its own code (it may count in rupees, not paise): a
change of it does not add the pack.

## Accessibility, SEO and page speed (Phase 3)

Every generated website is checked for the basics of accessibility (WCAG 2.1 A/AA), gets its SEO files by code, and has the
JavaScript of each page measured (`lib/build/audit.ts`, `lib/seo.ts`).

- **Accessibility, read from the code's structure** (the TypeScript parser, not text patterns). These problems block delivery until
  they are fixed: an image without alt text, a form field without a label, a button or link with only an icon and no name, a
  positive `tabIndex`, a page without a language. They are first sent to the one-pass quality repair, and then, before any sandbox
  time is spent, to the Fixer with file, line and rule. At most 2 repair rounds go to accessibility alone: whatever is left after
  that is reported and does not fail a build that works. A clickable `<div>` and a page without a main heading are hints only.
  Build_Core's own components and blocks pass every rule (tested).
- **SEO by code**: `app/sitemap.ts` (public pages only, never admin, dashboard, checkout, account or `[id]` pages),
  `app/robots.ts` (keeps search engines out of those areas), a title for every client page ("Doctors | Sunrise Clinic", through a
  small `layout.tsx` next to it), and root metadata with a title template, a description taken from the SRS, Open Graph and
  `metadataBase` from `NEXT_PUBLIC_APP_URL`. A file the AI wrote itself is never replaced.
- **Page weight**: the "First Load JS" of every page is read from the sandbox's `next build` output. Pages over the budget are
  reported in the verification record and the build's done event (not blocking).

Studio setting (optional): `PAGE_BUDGET_KB` = the JavaScript budget per page in kB (default 250, never below 100).

The results are saved with each build (`verification.audit`) and added to the report of a failed build.

## Deploy anywhere (Phase 3)

The editor's **Deploy live** window (`components/DeployDialog.tsx`, `lib/deploy/`) puts a generated website online on the
person's OWN accounts. Build_Core pays nothing for hosting. Every host is in the list (`lib/deploy/catalog.ts`), in one of three
groups:

| Group | Hosts | What happens |
| --- | --- | --- |
| One click | Vercel, Render, Railway, Heroku, DigitalOcean App Platform | Build_Core creates the project, the database (or uses theirs), all settings and a production deployment, follows the build, runs a health check (home page, robots.txt, database) and connects a domain they already own (DNS records shown, re-check button). |
| Guided | Netlify, Render, Railway, Heroku, DigitalOcean App Platform, Koyeb, Fly.io, any VPS with Docker (Hostinger / GoDaddy VPS, DigitalOcean, AWS, Google Cloud, Azure ...), Node.js panels (Hostinger / GoDaddy Node.js, cPanel, Plesk), AWS Amplify / Cloud Run / Azure | A personal "deploy kit": a ready settings block (database, fresh session secret and admin password, site address, trial key, own provider keys) and the steps for that host, plus Push to GitHub / Download ZIP. Hosts marked "one-click coming" get one-click next. |
| Unsupported | Shared PHP hosting, static-only hosts | Said clearly, with the reason and what to use instead. |

One-click hosts other than Vercel (`lib/deploy/hosts/`, one adapter per host, `lib/deploy/host-service.ts`): Render, Railway and
DigitalOcean build from a NEW repository in the person's GitHub account (Build_Core pushes the project there with their GitHub
token; later deploys add one commit), so the host must be allowed to read their GitHub repositories (connect GitHub in the host
once). Heroku takes the code as an upload (.tar.gz), no GitHub needed. Each host is paid by the person to the host: Render's API
cannot create free services, so one-click Render uses its Starter plan (the guided steps still allow the free plan); Heroku has no
free plan; Railway and DigitalOcean are usage-based / from about $5 a month. When a host gives the site another address than
expected, the address setting is fixed and the site is built once more. Domains: the DNS records each host asks for, and "Check
again" opens https://<domain> itself.

Databases (`lib/db-engines.ts`): a new free PostgreSQL on Neon (created with the person's Neon API key), or their own database by
URL: **PostgreSQL** (Supabase, AWS RDS, Google Cloud SQL, Azure, DigitalOcean, Railway, Render, own server), **MySQL / MariaDB**
(PlanetScale, TiDB, Hostinger MySQL ...), **SQL Server / Azure SQL**, **CockroachDB**, **MongoDB / Atlas**, and **SQLite** (a
file, only on a VPS or a Node.js panel, where the disk stays), or on a VPS the PostgreSQL in docker-compose.yml. The AI always
writes the site for PostgreSQL and the build is verified there; for another database Build_Core converts the Prisma schema (long
text columns, enums as text where there are none, ids in MongoDB's _id, relations checked by Prisma on SQL Server ...) and the few
query options only some databases have, and refuses with the reason what cannot work there (for example the site's own SQL).
`tests/db-engines.test.ts` has Prisma validate every converted schema; `npm run test:build` type-checks a whole generated site
against the Prisma client of every database. Not yet run against live MySQL / SQL Server / MongoDB servers.

Security: the person's Vercel token, Neon key and database URL are used for the request that needs them and never stored or logged
(provider errors are scrubbed of tokens and connection strings). The admin password is shown once. The studio keeps only ids,
the address, the state, the health check and the domains (`SiteDeployment`). If a first deploy cannot start, the new project and
database are removed again; a database the person brought is never touched. The health check only fetches the site's own
`*.vercel.app` address or a domain they connected.

After pulling this change run `npx prisma db push` once on the studio database (table `SiteDeployment`, with the columns `provider` and `hostData`).

Manual checklist: with a free Vercel token and a Neon key, deploy a built shop -> the admin password appears once, the status
goes Building -> Live with three green checks, the site opens and /admin/login works; deploy again -> no new database; connect
a domain you own -> the A or CNAME record is shown, "Check again" turns it to Working after the DNS change. Pick "Any VPS" ->
the kit shows the .env block and the docker compose steps.

## Project documents (Phase 4b)

Every finished paid build gets five documents, **made by code from its files and from the results of its build check**, not
written by the AI (`lib/docs/`):

| File | What is in it |
|---|---|
| `docs/SRS.md` | Requirements in the ISO/IEC/IEEE 29148 structure: users and roles, every page (FR-P), endpoint (FR-A) and table (DR) read from the code, quality requirements (NFR) with their measured results, and a traceability table (requirement → file → check → result). The AI's description is kept as an appendix. |
| `docs/DIAGRAMS.md` | Site map, data model (ER), API map and the tested user journeys, as Mermaid (GitHub draws them). |
| `docs/TEST_REPORT.md` | Each sandbox step with its time, every page and endpoint that was opened, every user journey and browser check with its evidence, accessibility / SEO / page weight, repair rounds, and what was **not** tested. |
| `docs/SECURITY_REPORT.md` | The security gate's decision and reasons, anonymous attack probes and logged-in attacks with their evidence, the dependency audit, the secrets scan, the protections found in the code (middleware, session, headers, rate limits) and who may call each endpoint. |
| `docs/COMPLIANCE.md` | The legal checklist of the site's kind of business, each item checked by code against the files: personal data (DPDP Act 2023 / Rules 2025) for every site, and when they apply children's data, healthcare (Telemedicine Practice Guidelines), selling online (Consumer Protection (E-Commerce) Rules 2020), food (FSSAI) and location tracking. Each item is ✅ Done (the file is named), ❌ Missing (with what to add) or 👀 Check yourself. It says plainly that it is a checklist, not legal advice or a certificate. |
| `docs/README.md` | An overview. |

They are part of the ZIP, the GitHub push and every deploy. They are also shown on **`/documents/<build>`** (the "Documents"
button in the editor), with "Download .md" and "Print / save as PDF". Only the owner on a paid plan can open them, and only
for a finished build. `GET /api/history/<id>/documents` returns them as JSON.

### Proof screenshots

When every browser check of a paid build passes, the sandbox photographs up to 5 of its main pages in Chromium: home, a listing
(products, services ...), sign-in, cart or booking, sign-up. The images are compressed JPEGs, about 60 KB each. The worker stores
them in the sandbox's Cloud Storage bucket under `proofs/<build>/<n>.jpg` and keeps only their names with the build
(`lib/proof.ts`). They appear in the test report, on the Documents page (tab "Screenshots") and in the ZIP
(`docs/screenshots/`). Not in the GitHub push or deploys.

Setup:
1. **Rebuild the sandbox image and update the Cloud Run job** (sandbox/README.md, "After updating this folder"). Older
   images take no screenshots, and nothing else changes.
2. **The bucket's lifecycle rule:** the old rule deleted everything after 1 day. Replace it so the sandbox's files still go
   after 1 day and screenshots after 90:

       echo '{"rule":[{"action":{"type":"Delete"},"condition":{"age":1,"matchesPrefix":["verify/"]}},{"action":{"type":"Delete"},"condition":{"age":90,"matchesPrefix":["proofs/"]}}]}' > lifecycle.json
       gcloud storage buckets update gs://$BUCKET --lifecycle-file=lifecycle.json

   If you set `VERIFY_BUCKET_PREFIX`, use that folder instead of `verify/`.
3. **On the studio (Vercel, or Cloud Run: add them to `.env` and run `node scripts/gcp-studio.mjs secrets ...`)**, also set `VERIFY_BUCKET` and `GCP_SERVICE_ACCOUNT_JSON`, with the same values as the worker, so the
   Documents page can show the screenshots. Without them, the page says so and the rest of the documents work.

Cost: about 300 KB per passing build. 1,000 builds come to about 300 MB, roughly $0.01 a month in Cloud Storage. Without a bucket
(`VERIFY_SANDBOX=local`), builds simply have no screenshots.

Each build now also keeps the details behind its verdict (`evidence` in its verification record: steps, probes with their
evidence, dependency findings, repair rounds; about 20 KB). Builds made before this change have no details, so their reports
show the summary only.

## Studio themes

The studio's own colours (not the generated websites: those have `lib/design`) come from a **studio theme**: CSS variables on
`<html data-studio-theme="…">` (`lib/studio-themes.ts`, written into the page by `app/layout.tsx`). `tailwind.config.ts` maps every
colour name the studio uses to them: `slate` (greys), `brand` (main accent), `wine` (the selected switch), `white` (the text colour),
`black` (overlays), `emerald` / `amber` / `red` / `rose` (success, warning, danger) and the surfaces `side`, `canvas`, `panel`,
`raised`, `hover`, plus `onwine` (text on a selected switch). The pages use no hard-coded colours.

Each theme is one short spec in `lib/studio-theme-specs.ts`: the sidebar (background and text), the workspace page, text, muted text
and lines, the main button (background and text), optionally the selected Website / App switch, and optionally `pair`, the same theme
in the other mode. `makeTheme()` in `lib/studio-themes.ts` builds the full palette from it: the grey and accent ramps, cards, hover,
accent text that reads on the page, tiles and soft tints. A sidebar that is dark on a light page (or light on a dark page) gets a
palette of its own, set again on the sidebar element (class `bc-side`), so everything inside it, menus included, takes the sidebar's
colours. To add a theme, add one line to the list: the tests check it. Wine and white keeps its hand-tuned colours.

**Luxe** (near-black, white text, bright gold buttons with black text) is the default. A saved choice that no longer exists (such as
`white` or `dark`) falls back to Luxe.

People choose in two places:

- **Profile menu → Theme** opens the theme chooser (`components/ThemeChooser.tsx`): every theme by group, each with its three colours
  (sidebar, page, button) and whether it is light or dark. A click, or the arrow keys, changes the studio at once.
- **The light / dark button** (sun / moon, `components/ThemeToggle.tsx`) at the top of the home page and in the editor's top bar, next
  to Export ZIP. It goes to the theme's `pair`; a theme without one goes to Luxe light (from a dark theme) or Luxe (from a light
  theme). Signed-out visitors can use it too.

The choice is kept in this browser (`localStorage` key `bc-studio-theme`) and applied by a tiny script in `<head>` before the page
paints, so there is no flash. No settings, no database change. The Razorpay payment window keeps the wine colour (#7A1F3D) in every
theme.

The themes, by group:

- **Black and gold:** Luxe, Luxe light, Champagne, Champagne light, Antique gold, Antique gold light, Classic gold, Classic gold light
- **Wine:** Wine and white, Soft wine, White and wine, Dark wine, Wine night, Midnight wine, Inverted
- **Calm (easy on the eyes):** Sage, Dusk blue, Lavender, Calm teal, Mist grey, Graphite blue
- **Colour:** Navy, Forest green, Indigo, Teal, Graphite and blue
- **Dark:** Graphite, Midnight navy, Logo indigo, Logo duo, Forest, Code dark, Ocean teal, Aubergine, Nord slate, Pure black,
  Emerald night, Royal indigo, Ruby charcoal, Steel cyan, Space grey, Neon terminal, Teal and coral, Mocha and mint

`tests/studio-colours.test.ts` checks the contrast of text, muted text, buttons, badges, switches and success / warning colours in
**every** theme and in each sidebar, that Luxe and Wine and white match their designs exactly, that no earlier colour is left and
that no page uses a hard-coded colour. The main-button text of Sage, Calm teal, Logo duo, Aubergine and Royal indigo (and the switch
of the last two) may be 4.2:1 instead of 4.5:1: a written exception that keeps their chosen colours. `tests/studio-theme-specs.test.ts`
checks the list itself: unique ids, valid colours, pairs that point to a theme of the other mode and back, and the light / dark rule.

Manual checklist: the home page and the editor open in Luxe. The sun / moon button switches between Luxe and Luxe light. Profile
menu → Theme: each theme changes the whole studio at once; reload: the choice stays and nothing flashes. Sage, then the button:
Forest green. Graphite, then the button: Luxe light. On a phone the chooser scrolls and shows two columns.

## Website or App

Users choose what to build: **Website** or **App** (a switch in the builder's chat box; "Build a website" and "Build an app" on
the home page open the builder with that choice, also across sign-in, as `/orchestrate?kind=app`).

An App build is the same full-stack project (same agents, same checks, same export and deploy), shaped as a mobile app
(`lib/app-mode.ts`):

- The agents get app rules: app screens instead of a marketing site, `/` is the home screen, 2 to 4 main sections and `/profile`.
- A bottom tab bar, `components/AppTabBar.tsx`, is **written by code** from the pages that exist (Home, up to 3 main sections such as
  Orders or Menu, then Profile; never sign-in, admin, legal or marketing pages). It is written again when pages are added (page
  completion, customizations), and `lib/project.ts` puts it into the layout, also into a layout the AI wrote. The Fixer cannot change
  it. Its presence marks a project as an App build (no database change).
- Like every project it installs on phones (see "Every website is also an app").

| | Website | App |
| --- | --- | --- |
| Build | 5 tokens (`BUILD_COST`) | 8 tokens (`APP_BUILD_COST`) |
| Free plan | yes | no: the API answers 402 `APP_NEEDS_PLAN` before charging; the builder offers an upgrade |

Old queued jobs without a kind are websites. Tests: `tests/app-mode.test.ts`; the real-build smoke test compiles an App build's tab bar
(with every icon it may use) and checks it is on the page.

### The App build's own agents

An App build runs the same steps, but each agent works to app rules, and the builder shows them by their app names: **App Spec**,
**App Screens**, **App API**, **App Data** and **Mobile QA & Security** (the chat box lists them when App is chosen, and they are the
agent tabs and the rows of the progress panel of an App build).

- **App API** (`APP_RULES_BACKEND` in `lib/app-mode.ts`): every answer is JSON, a signed-out request gets 401 JSON (never a redirect),
  a create is safe against a double tap (the same record of the same user within 10 seconds is returned instead of a duplicate),
  lists are newest first and at most 50 items, and a user's data is sent with `Cache-Control: no-store`.
- **App Data** (`APP_RULES_DATABASE`): an `@@index([userId, createdAt])` on every model that belongs to a user. Neither rule adds a
  field or changes the contract's shapes, so the screens, the API and the schema that are written side by side still match. Both
  rules also apply when an App build's API or database is customized.
- **Phone checks in the code** (`lib/build/app-checks.ts`, run by the verify loop before any sandbox time, like the accessibility
  rules, at most `APP_REPAIR_ROUNDS` = 2 rounds): a form field with text under 16px (iPhone zooms in), `h-screen` / `100vh` (use
  `min-h-dvh`), a button or link that only appears on hover, a fixed width over 430px outside a scroll box. The Fixer repairs them;
  the files it may not change are not checked. Websites are never held up by these checks.
- **Browser check at phone size** (`sandbox/browser.mjs`): an App build is opened at 390 x 844 with touch (a website stays at
  1100 x 760), and a screen wider than the phone is reported (`phone-width`, medium: a warning, it does not fail the build).
  Your local worker uses this at once; the Cloud Run sandbox gets it when its image is rebuilt and deployed.
- The builder shows an App build's Live Preview in a phone frame (390px wide).

Manual checklist (App agents): choose App: the heading becomes "What app do you want to build?" and the five app agents are listed;
build an app: the progress panel says App Spec, App Screens, App API, App Data, "Checking your app"; the worker log shows a
`phone` pre-check round only when the code had a phone problem; the result opens with app agent tabs and the preview in a phone
frame; a website build shows none of this.

Manual checklist: as a Free user choose App (the note and "Upgrade to Build Apps" appear, nothing is charged); as a paid user build
an app (the button says 8 tokens); open the result on a phone: bottom tabs, the active tab highlighted, no tabs on /login and /admin,
the install card sits above the tabs; customize "add a favourites page" and see a new tab.

## The builder's screens

The builder (`/orchestrate`) shows one thing at a time:

1. **Start**: only a centred chat box (`app/orchestrate/editor/IdeaComposer.tsx`): Website / App, the idea, Enhance, Talk to build,
   Build (which opens Agent 1's planning chat, see "The agents ask you"). Nothing else until a build starts. There is no Advanced
   Build any more: the planning chat asks every build as much as it needs.
2. **Building**: only the live progress (`components/BuildProgress.tsx`, full size). The editor, the code and Export ZIP are hidden
   until the build is done, so nothing half-built can be copied or downloaded.
3. **Result**: the Code Editor and Live Preview tabs, with the agents as tabs above the code (`AgentTabs.tsx`). New Chat goes back
   to Start; opening a build from History goes to Result.

The "Multi-Agent Pipeline" list in the sidebar was removed (the agent tabs replace it).

**No visible prompt limit.** The idea box has no counter and no `maxLength`. A hidden cap, `IDEA_MAX_CHARS` = 10,000 characters in
`lib/prompt-limits.ts`, only stops a pasted book (every character is paid AI input on every agent). The server uses the same file:
`/api/clarify` and `/api/enhance` accept up to 10,000, `/api/orchestrate` up to 50,000 (`BUILD_PROMPT_MAX`: the idea plus every
question and answer of the planning chat), and Enhance may write up to 4,000.

Tests: `tests/builder-ui.test.ts` (the three screens, the chat box, the agent tabs, the prompt cap, the App agents, the phone checks;
its real-browser test runs only with `RUNNER_PLAYWRIGHT` set). Manual checklist: open the builder: only the chat box shows; paste a
2,500-character idea: all of it stays; build: only the progress shows, then the editor opens by itself; New Chat: back to the chat
box; on a phone with the menu closed, the menu button shows at the top.

## The agents ask you

There is no Advanced Build any more. Every build (website 5 tokens, app 8) works like this:

1. **Planning chat, before any code** (`lib/planning.ts`, `/api/clarify`, `app/orchestrate/editor/PlanningChat.tsx`). Build opens a chat:
   Agent 1 reads the idea and asks up to 5 questions, each with tap-to-pick answers, a box for your own answer and "Decide for me".
   After "Send answers" it reads everything again and asks more, round after round, until nothing important is unclear ("I have
   everything I need"). **Build now** works at any time; unanswered questions are left to the agents ("You decide"). Asking is free:
   tokens are charged only when the build starts (the plan and token check happens before the chat, so it always ends in a build).
   A hidden safety cap stops the asking after `PLANNING_MAX_ROUNDS` = 8 rounds. The build receives the idea plus every question and
   answer ("PLANNING ANSWERS"). For an App build the questions are about screens and tabs.
2. **Key moments during the build** (`lib/build/verify-loop.ts`, `lib/build/job-runner.ts`). When the repairs are really stuck (two
   rounds without fewer errors), the progress screen asks: "Try once more, another way" or "Stop and return my tokens". The build
   waits up to 10 minutes (`ASK_WAIT_MS`); its time limit is paused meanwhile (the AI calls and the checks get the waited time back).
   No answer = stop and refund, the safe and cheaper choice, and the report says there was no answer. Asked at most once per build.
   The answer goes to `POST /api/orchestrate/jobs/<id>/answer`; it is kept as an event row under the key `<jobId>:answers` (no new
   table): the first answer counts, the person's or the default after the wait.

**Pages that read the address bar go inside `<Suspense>`.** Next.js 15 refuses to build a page that calls `useSearchParams()`
outside a `<Suspense>` boundary, and every site has `/reset-password`, which reads the link's token that way. The AI often put the
`<Suspense>` inside the component that calls the hook, which does not count: the Sunrise Bakery build of 23 December got stuck on it
with one problem left. The platform now wraps such pages itself (`wrapSearchParamsPage` in `lib/quality.ts`), after the agents and
after every Fixer answer (`lib/build/fixes.ts`). Checked with a real Next.js 15.5.29 build: failed before, builds after. Tests:
`tests/suspense-wrap.test.ts`.

**Only what was asked.** A template (shop, school, clinic, booking ...) adds what such a site usually has. When the idea says
"only these pages", "exactly these", "no extra pages" and similar (`EXACT_SCOPE` in `lib/industries.ts`), the template still
recognises the kind of site and keeps its LEGAL rules (children's data for schools, the telemedicine rules for clinics), but adds
no pages, entities, endpoints or blocks of its own, and Agent 1 gets `EXACT_SCOPE_RULE`. When the idea matches a template and does
not say so, the planning chat's first round asks it (by code, not left to the AI): "Should Build Core also add what a <kind> site
usually has (/courses, /admissions ...), or build only what you listed?" with "Only what I listed" / "Add the usual pages too".
The worker log line `BUILD SCOPE` shows `exactScope`. Tests: `tests/exact-scope.test.ts`.

**No online payment means none.** An idea that says "pay on delivery", "cash on delivery", "no online payment" and similar
(`NO_ONLINE_PAYMENT` in `lib/blocks/catalog.ts`) gets no Razorpay / Stripe block, not from its words, not as a shop and not from the
shop template, and Agent 1 gets `NO_ONLINE_PAYMENT_RULE` (orders are PENDING, paid on delivery or pickup, no gateway). Code that
already uses the payments block keeps it.

## Notify me by email

The planning chat and the building screen have a **Notify me by email** button (website and app builds alike). When it is on, the
worker emails the person when the build is ready, when it stopped (tokens returned), and when the build waits for their answer to a
question (`lib/build-notify.ts`). The choice is remembered in the browser for the next builds. It goes to
`POST /api/orchestrate/jobs/<id>/notify` (kept under `<jobId>:notify`, the last switch counts). Plain-text emails through the same
SMTP as the sign-in codes: **the worker's `.env` needs `EMAIL_SERVER` and `EMAIL_FROM`** (copy them from the web app's settings),
otherwise nothing is sent. An email problem never changes the build.

| Variable | Default | What it does |
| --- | --- | --- |
| `STUDIO_PUBLIC_URL` | `AUTH_URL` / `NEXTAUTH_URL` when not localhost | The studio's public address for the link in build emails, e.g. `https://buildcore.com`. Set it in the worker's `.env` when `AUTH_URL` there is `http://localhost:3000` (otherwise the email has no link). Optional. |

Tests: `tests/agents-ask.test.ts` (planning chat, build questions, the answer and notify endpoints, emails, the repair progress fix, no
online payment); the real-database test (`tests/queue-store.db.test.ts`, CI) proves that two answers at the same moment leave one.
Manual checklist: click Build: Agent 1's questions appear; pick, type, "Decide for me", Send answers, see a second round or "I have
everything I need"; Build now charges 5 (website) or 8 (app); turn on "Notify me by email" and get the email when the build ends;
during a build whose repairs get stuck, the question card appears in the progress screen and the answer is shown in the activity list.

## Every website is also an app

Every generated project installs on phones like an app (a PWA) and is ready for Google Play. The files are written by code, not by
the AI (`lib/app-shell.ts`, `lib/app-shell-sources.ts`), and the AI and the Fixer cannot replace them:

| File in the generated project | What it does |
| --- | --- |
| `lib/app-brand.ts` | Name, short name, initials and colours, written for every build from the site's name and theme (`app/theme.css`) |
| `app/manifest.ts` | The web app manifest at `/manifest.webmanifest` (Next.js links it by itself) |
| `lib/app-icon.tsx`, `app/pwa-icon/{192,512,maskable}`, `app/apple-icon.tsx`, `app/icon.tsx` | PNG icons drawn from the colours and initials at build time (Android, iPhone, browser tab) |
| `components/PwaRegister.tsx` | Registers `public/sw.js`; on phones offers "Install" (Android) or the Share, "Add to Home Screen" steps (iPhone). Never on `/admin`, never inside the installed app; "Not now" is remembered for 30 days |
| `public/sw.js`, `public/offline.html` | A page in the site's colours when there is no internet. API calls and pages are never cached (private data) |
| `app/.well-known/assetlinks.json/route.ts` | The Google Play link (Trusted Web Activity). Answers 404 until the site's host has both settings below |
| `MOBILE_APP.md` | The owner's guide: install from the browser, Google Play with PWABuilder, App Store, background location (Capacitor) |

If the AI writes its own `app/layout.tsx` without the install prompt, `lib/project.ts` adds it before `</body>`. AI files that would
clash (another manifest, icon or service worker, e.g. `public/manifest.json`, `app/icon.png`) are refused.

Settings of a **generated site** (in its host, not in the studio; listed in its `.env.example`):

| Setting | Example | Meaning |
| --- | --- | --- |
| `ANDROID_PACKAGE_NAME` | `com.chaicorner.app` | The Google Play app's package ID |
| `ANDROID_SHA256_FINGERPRINTS` | `AA:BB:…` (32 pairs, comma-separated for several) | SHA-256 fingerprint(s) of the app's signing key (PWABuilder's and Play Console's) |

Tests: `tests/app-shell.test.ts`; `SMOKE_BUILD=1 npx vitest run tests/scaffold-build.test.ts` builds a real project, starts it and
checks the manifest, the PNG icons (sizes read from the files), the service worker, the offline page and the 404 of the Play link.

Manual checklist: build a site, deploy it, open it on an Android phone in Chrome (an "Install" card appears after a few seconds;
install it; the icon shows the site's initials in its colour; it opens without the browser bar), open it on an iPhone in Safari (the
Share, "Add to Home Screen" card appears after about 8 seconds), switch the phone to airplane mode and open the app (the offline
page in the site's colours).

## Hosting the studio on Google Cloud Run

The studio runs on Google Cloud Run in Singapore (`asia-southeast1`), behind Google's load balancer at your own domain, with one
copy always running. Files: `Dockerfile` (the container: Next.js standalone server, no keys inside), `cloudbuild.yaml` (build,
push, roll out), `scripts/gcp-studio.mjs` (the one-time setup and later key updates), `.dockerignore` and `.gcloudignore` (your
`.env` never leaves your computer except as Secret Manager secrets).

**Before you start:** the Google Cloud CLI on your computer (`gcloud auth login`, then `gcloud config set project <id>`), billing on
the project (the same one as the sandbox is fine), and your `.env` with the real keys.

1. **Try it without changing anything:**
   `node scripts/gcp-studio.mjs setup --project <id> --domain buildcore.com --dry-run` prints every command it would run.
2. **Set it up:** the same without `--dry-run`. It turns on the services, creates the image registry, an account for the studio
   (it can only read its secrets) and one for Cloud Build, builds and rolls out the studio (about 10 minutes), copies every key of
   your `.env` into Secret Manager (through standard input, never printed), sets the studio's address to `https://buildcore.com`,
   and creates the load balancer: a fixed address, a Google-managed certificate for `buildcore.com` and `www.buildcore.com`,
   `www` and `http://` moving to `https://buildcore.com`. If a step fails (often just after turning a service on: wait a minute),
   run the same command again; finished steps are skipped.
3. **DNS:** at your domain registrar, point `buildcore.com` and `www.buildcore.com` (A records) at the address the script prints, and
   remove the old records. `node scripts/gcp-studio.mjs status --project <id> --domain buildcore.com` shows the address, whether
   the certificate is ACTIVE (15 to 60 minutes after DNS) and whether the site answers.
4. **Change these addresses to `https://buildcore.com`:** the Razorpay webhook (`/api/razorpay/webhook`) and the Stripe webhook
   (`/api/stripe/webhook`) in their dashboards, the Google sign-in redirect URI (`/api/auth/callback/google`) in the Google Cloud
   console, the GitHub secret `SITE_URL` (debug agent) and the variable `BENCHMARK_URL`.
5. **Roll out on every push to main:** connect the repository once in the Cloud Build console (Triggers, Connect repository, GitHub),
   then `node scripts/gcp-studio.mjs trigger --project <id> --domain buildcore.com`. Without a trigger,
   `node scripts/gcp-studio.mjs deploy ...` rolls out the current code by hand.
6. **After a key changes or a new one is needed** (rotation, a new provider, settings that other sections of this README say to set
   "on the studio (Vercel)", such as `BENCHMARK_SECRET` or `VERIFY_BUCKET`): edit `.env`, then
   `node scripts/gcp-studio.mjs secrets --project <id> --domain buildcore.com`. The Cloud Build trigger deploys `main` like Vercel did.
7. Keep the Vercel project for a week as a fallback (point DNS back if needed), then delete it.

What is different from Vercel:
- **Visitor address:** Google adds the visitor's real address at the end of `X-Forwarded-For` and keeps whatever the visitor sent in
  front of it, so the studio reads the address Google added (`lib/client-ip.ts`, `CLIENT_IP_HOPS=1` behind the load balancer,
  set by `cloudbuild.yaml`). Rate limits cannot be dodged with a fake header. On Vercel nothing changes.
- **Long requests:** Cloud Run allows the editor's AI streams up to 60 minutes (`--timeout=3600`); the load balancer allows the same.
- **Only through the domain:** the service takes traffic only from the load balancer (`--ingress=internal-and-cloud-load-balancing`),
  so its `run.app` address does not answer from the internet.
- **Visitor location** on the admin activity page comes from the load balancer (`X-Client-Region`, `X-Client-City`).
- Settings live on the Cloud Run service (Secret Manager for keys); `cloudbuild.yaml` never changes them, so a rollout keeps them.

Cost (Google's list prices, December 2026; Singapore is a "Tier 2" region and costs a little more than these): the load balancer
about $18 a month plus $0.008 per GB; one copy always running (1 vCPU, 1 GiB) about $13 a month while idle; requests beyond the monthly free allowance (180,000 vCPU-seconds, 360,000 GiB-seconds,
2 million requests) $0.000024 per vCPU-second. Cloud Build has 2,500 free build-minutes a month. At launch traffic, expect roughly
$35 to $50 a month in all.

Manual checklist after going live: open `https://buildcore.com` and `https://www.buildcore.com` (moves to the first),
`http://buildcore.com` (moves to https), sign in with Google, buy the smallest token pack with Razorpay test mode (the webhook
arrives), run a customization for a few minutes in the editor (the stream does not stop), and check that the admin activity page
shows your city.

## Privacy and consent (India DPDP Act)

The studio asks for consent the way India's Digital Personal Data Protection Act 2023 and the DPDP Rules 2025 require
(`lib/consent.ts`, version `TERMS_VERSION`):

- **Required to use the studio:** the Terms, the Privacy Notice (`/privacy`) and "I am 18 or older", on `/terms-consent`. Accepting an
  older version does not count: everyone sees the page once again after this update, and again whenever `TERMS_VERSION` changes.
  The routes that send a person's words to the AI (builds, changes, questions, prompt improvement, voice) also refuse with
  `CONSENT_REQUIRED` until then (`lib/consent-guard.ts`).
- **Optional and separate:** "use my prompts to improve Build_Core". Never ticked for the person, off for everyone who accepted the
  old terms, and switchable at any time in Profile → Privacy & data (`/account/privacy`). The studio works the same either way.
- **Proof:** every decision is a `ConsentRecord` row (purpose, yes/no, version, where, when; no IP address).
- **Using data to improve Build_Core:** only with `scripts/export-improvement-data.ts`. It takes prompts of people who opted in,
  removes personal details and keys, leaves out prompts about children or health, and never takes the code or text the AI providers
  wrote (Google's and Anthropic's terms forbid training models on it). Run it again before every use, so withdrawn consent counts.
- **Erasure:** an admin deletes an account on `/admin/users/<id>` (type the email to confirm, `lib/account-erasure.ts`): everything
  personal is deleted; payment references stay for tax law; AI cost and error records stay without the person.
- **Retention:** activity and sign-in logs are deleted after `ACTIVITY_RETENTION_DAYS` (default 180), error reports a year after they
  were last seen, by the scheduled call to `/api/debug/run` (`lib/retention.ts`).
- **Gemini must be on a paid (billing) account.** The Privacy Notice says the AI providers do not train on prompts; that is true for
  Gemini only with billing on (on the free quota Google uses prompts to improve its products).

Settings shown on the Terms and the Privacy Notice (the Consumer Protection (E-Commerce) Rules and the DPDP Act ask for them; `/admin`
warns while one is missing):

| Setting | Example |
|---|---|
| `LEGAL_NAME` | the registered name of your business, e.g. "Build_Core Technologies" or your own name as a sole proprietor |
| `BUSINESS_ADDRESS` | its postal address |
| `CONTACT_EMAIL` | customer care, e.g. support@buildcore.com |
| `GRIEVANCE_OFFICER_NAME` | the person who answers complaints and privacy requests |
| `GRIEVANCE_EMAIL` | their address (default: `CONTACT_EMAIL`) |
| `ACTIVITY_RETENTION_DAYS` | optional, 30 to 730, default 180 |

After applying: `npx prisma db push` (new fields on `User`, new table `ConsentRecord`). This is a checklist made with care, not
legal advice: have a lawyer read the Terms and the Privacy Notice before launch, and before using any data for training.

## Studio security (Phase 5)

- **Rate limits shared by every server** (table `RateLimit`, `lib/rate-limit.ts`). Password sign-in: 10 tries per email and
  40 per address in 15 minutes. New accounts: 5 per address per hour (each gets free tokens). Per person per hour: 40 free AI
  calls (questions, prompt improvement), 120 voice calls, 10 tester-code tries (30 per address), 20 checkouts, 30
  exports (GitHub push, deploy, deploy kit, trial keys), 60 builds/customizations. Over the limit: HTTP 429 with
  `Retry-After`. Each `/api/debug/run` cron call deletes finished windows. The older per-instance limit in `proxy.ts`
  (120 requests a minute per address) stays as a first layer.
- **Request size limits** (`lib/body-limit.ts`): 64 KB by default, 2.5 MB for builds/customizations, 4.5 MB for GitHub push,
  512 KB for payment webhooks. `proxy.ts` answers 413 to a larger Content-Length, and routes stop reading a streamed body at the
  same limit.
- **Plan refills** (Stripe and Razorpay) raise the balance with one conditional write, so a build that reserves tokens at the
  same moment is never undone.
- **Admins**: with `ADMIN_EMAILS` empty, only a local `npm run dev` treats signed-in people as admins. Every deployment
  (production, preview, test) needs `ADMIN_EMAILS`.
- **Payments**: the studio's own Stripe and Razorpay webhooks accept only correctly signed events (Stripe: not older than
  5 minutes). The Razorpay return check grants only what Razorpay's own copy of the order says, and only to its owner. All of
  this is tested in `tests/security-5d.test.ts`.
- **Logs without secrets** (`lib/redact.ts`): before an error or a provider message is stored, keys and tokens are replaced and
  e-mail addresses are hidden. This covers payment, AI, GitHub, Neon, Render, Heroku, DigitalOcean, AWS and e-mail provider keys,
  JWTs, database URLs with passwords, private keys, and Build_Core trial tokens.
- **Browser error reports** (`/api/debug/report`): 20 a minute per address and 200 a minute in total, across all servers.
- **GitHub tokens**: the studio suggests a fine-grained token (All repositories; Administration and Contents: Read and write;
  7-day expiry). A classic `repo` token still works.

No new settings. After pulling this, run `npx prisma db push` once (new table `RateLimit`).

### Code health (Phase 5b)

- The editor page (`app/orchestrate/EditorClient.tsx`, was 2,316 lines) keeps the state and the build/customize flow. Its
  parts are in `app/orchestrate/editor/`: `agents.ts` (agent tabs), `useBilling.ts` (plan, tokens, checkout),
  `usePersistentToggle.ts` (remembered open/closed panels), `PricingModal`, `HostingDialog`, `HistoryList`, `IdeaComposer` (the
  first screen's chat box), `AgentTabs` (the agent tabs above the code), `ProfileMenu` and `exportZip.ts` (the ZIP download). Add new parts there: a test keeps `EditorClient.tsx` under 1,600 lines.
- Removed: the old `stripe/` copies of the Stripe routes (the real ones are `app/api/stripe/*`), and the `build:secure`
  obfuscation step with its `javascript-obfuscator` package. The studio's security comes from server-side checks, not from
  hiding the browser code.
- The lint baseline is now 50.

### Error monitoring and cost per build (Phase 5c)

**Errors.** Uncaught server errors, browser errors, build-worker errors and every API route that answers 500 are stored on
`/admin/debug`. Repeats of the same error are grouped, and the debugging agent writes a diagnosis. New: the admins get an
email the first time an error appears, and when a resolved one comes back. Repeats never send email. The email uses the same SMTP
settings as the sign-in codes, so it costs nothing extra.

| Setting | Default | What it does |
|---|---|---|
| `ERROR_ALERT_EMAILS` | `ADMIN_EMAILS` | Who gets error alerts (comma-separated) |
| `ERROR_ALERTS_PER_HOUR` | `10` | At most this many alert emails per hour, across all servers |
| `ERROR_ALERTS` | on | `off` = no alert emails (errors are still stored) |

Alerts need `EMAIL_SERVER` and `EMAIL_FROM`; without them nothing is sent.

**Cost per build** (`/admin/costs`). Every AI call and every sandbox run is tagged with its build
(`lib/cost-scope.ts`): the build itself, its customizations and their checks, its reviews. The page shows, per build:
- the first build's cost
- what later changes cost
- AI tokens, sandbox minutes and repairs
- totals and the average and median finished build
- cost per day
- the cost of AI work that is not tied to a build (questions, prompt help, voice)
- **what failed builds cost**: builds that were not delivered still used AI and sandbox time (the tokens were refunded)
- **what one repair round costs** (the Fixer's calls plus the check after them), and where first builds' money goes: the agents
  writing the site, the Fixer repairing it, the sandbox checking it. Each AI call's purpose names its agent (`build/frontend`,
  `build/fixer` ...), which also shows on the integrations page. No database change.

These are estimates at list prices: free tiers and discounts are not taken off.

| Setting | Default | What it does |
|---|---|---|
| `AI_PRICES` | built-in table | JSON, USD per 1M tokens: `{"gemini-3.5-flash":{"in":0.5,"out":3}}`. Adds or replaces model prices. A model with no price shows as "price unknown" and is not guessed |
| `SANDBOX_VCPU` / `SANDBOX_MEMORY_GIB` | `4` / `8` | Size of the Cloud Run sandbox job (as created in `sandbox/README.md`) |
| `SANDBOX_PRICE_VCPU_SECOND` / `SANDBOX_PRICE_GIB_SECOND` | `0.000018` / `0.000002` | Cloud Run job prices; some regions cost more (for example 0.0000216 / 0.0000024) |
| `SANDBOX_LOCAL_COST_PER_MINUTE` | `0` | Price of a minute of the local sandbox (`VERIFY_SANDBOX=local`) |

Built-in prices, checked 2026-12-21, USD per 1M tokens in / out:
- Gemini 3.8 Flash and 3.7 Flash: 0.75 / 3.75 until 2026-12-31, then 1.50 / 7.50 from 2027-01-01
- Claude Sonnet 5.5: 2 / 10

After pulling this, run `npx prisma db push` once (new table `SandboxRun`, and `historyId` / `jobId` on `AiCallLog`). Costs are
recorded from then on. Older AI calls have no build and show under "not tied to a build".

## Public benchmark

A fixed suite of 50 realistic requests (`benchmarks/prompts.ts`: shops, clinics, schools, bookings, SaaS, food, logistics, local
services, events, real estate, non-profits, jobs, fitness), plus 3 everyday ideas used only by the `standard` suite. Each is built exactly like a paying customer's PRO build: written,
compiled, run, tested with user journeys and attacks, and repaired. Nobody is charged tokens, and the studio database is not used.

For every build it records:
- compiled on the first try
- all journeys passed on the first try
- delivered as a working site
- repair rounds
- security findings
- time to a working site
- cost: AI tokens and sandbox minutes, priced with `lib/costs.ts`

Results are on the public page **`/benchmark`**, with the trend and every prompt.

Every run costs real AI money, so **the benchmark only runs when you start it** (GitHub: Actions, benchmark, Run workflow, and
choose the suite). It no longer starts by itself on releases or on the 1st of the month.

| Suite | Prompts | Cost (estimate) | For |
|---|---|---|---|
| `standard` | 8 everyday ideas: bakery with orders, to-do, clinic appointments, school portal, portfolio with contact form, small online store, event booking, habit tracker app | ~$8-16 | do builds pass the first time? |
| `pilot` | 5 | ~$10 | measuring real costs |
| `gate` | 10 | ~$20 | before a release (fails when clearly worse than the last gate run) |
| `full` | 50 | ~$100 | the published trend on `/benchmark` |

**On your own PC: `npm run benchmark:local`.** Runs the `standard` suite with the sandbox from your `.env` (`VERIFY_SANDBOX=local`,
the same as `npm run worker`), one build at a time, and prints a table per idea: passed first time (yes/no), repair rounds,
minutes and AI cost; the run is saved in `benchmark-results/`. It uses the AI keys from `.env` but never the studio database,
charges no user, and is never published. Expect about 10 to 20 minutes per idea on a laptop.

**Release rule** (`lib/benchmark.ts`). A run must not be clearly worse than the previous run of the same suite. The checks:
- first-try and delivered rates
- repairs
- security findings and blocked builds
- time to a working site
- AI tokens and sandbox minutes per build

Dollars are shown but do not block a release, because provider prices change on their own. Small runs vary more, so the
10-prompt check only fails on large drops (20 points, against 8 for the full run). A run where fewer than 70% of builds reached
the sandbox (an outage) is "inconclusive" and has to be run again. A regressed or inconclusive release check turns the GitHub
release's benchmark job red. Vercel still deploys `main` by itself, so the rule is: **publish a release only when its benchmark
job is green**.

**Setup** (`.github/workflows/benchmark.yml`):
1. On the studio (Vercel), add `BENCHMARK_SECRET`: a random string of at least 24 characters. Run `npx prisma db push` once (new table `BenchmarkRun`).
2. In GitHub → Settings → Secrets and variables → Actions:
   - **Secrets:** `BENCHMARK_SECRET` (the same value), `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` (the ones you use), `GCP_SERVICE_ACCOUNT_JSON`, and optionally `PEXELS_API_KEY` / `UNSPLASH_ACCESS_KEY`.
   - **Variables:** `BENCHMARK_URL` (your studio address, for example `https://build-core-sigma.vercel.app`), `GCP_PROJECT`, `GCP_REGION`, `CLOUD_RUN_JOB`, `VERIFY_BUCKET`, and the same `GEMINI_MODEL` / `ANTHROPIC_MODEL` / `OPENAI_MODEL` / `AI_ROUTING` / `AI_PRICES` as the studio, if you set them.
3. Actions → benchmark → Run workflow → `pilot`. Check the cost per build on `/benchmark` (and in the job summary) before the schedule starts.

To run it on your own machine (same settings in `.env`), add `--publish` only if you want the run on `/benchmark`:

    node --env-file=.env --conditions=react-server --import tsx scripts/benchmark.ts --suite pilot

## Quality gates

| Command | What it checks |
| --- | --- |
| `npm run typecheck` | TypeScript, whole studio including tests |
| `npm run lint:ratchet` | ESLint; fails if the error count rises above `.lint-baseline.json` (lower it as you fix things) |
| `npm test` | Unit tests (AI router and adapters with mocked providers, build queue, worker, runner, pipeline, end-to-end build flow with a scripted AI, project assembly, scaffold, schema parity, version history and diffs, integration blocks) |
| `npm run audit:scaffold` | Dependencies of every generated website (needs network): fails on a high / critical advisory that is not accepted in `security/audit-allowlist.json` |
| `npm run test:verify` | Slow (about 6 min, needs network): the REAL compiler and repair loop with a scripted AI: a type error, a failure only `next build` sees, a page that crashes at runtime, and a Fixer that does not fix it |
| `JOURNEY_DATABASE_URL=... npx vitest run tests/journeys-real.test.ts` | Slow (about 3.5 min, needs PostgreSQL): the reference shop and its 8 flawed variants, built and run for real, checked by the journey tester |
| `JOURNEY_DATABASE_URL=... npx vitest run tests/browser-real.test.ts` | Slow (needs PostgreSQL and Chromium, see above): the good shop, the same shop with other words and another design, and its 6 page flaws in a real browser |
| `npm run test:build` | Slow (about 4 min, needs network): generates a project, installs it, type-checks and runs `next build`, and proves that a type error fails the build; then the same for a project with every integration block and the design system (and checks the theme reached the CSS) |

The queue's SQL is also tested against a real PostgreSQL and a real MySQL in CI (`tests/queue-store.db.test.ts`, 12 workers
claiming at once, owner guards, event keys). To run it locally against a database on this machine:
`QUEUE_DB_TEST=1 DATABASE_URL=postgresql://...@localhost/... npx vitest run tests/queue-store.db.test.ts` (it refuses other hosts).

CI (`.github/workflows/ci.yml`) runs all of these on every push and pull request.

## Generated projects

`lib/project.ts` is the single place that assembles the files of a generated project (ZIP export, GitHub push and the build
sandbox all use it). The scaffold (`lib/scaffold.ts`) pins exact dependency versions and no longer disables type or lint
errors during the build; AI-written files cannot overwrite scaffold-owned files such as `next.config.mjs`, `package.json`
or `middleware.ts`.
