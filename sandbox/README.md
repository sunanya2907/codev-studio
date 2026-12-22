# Build sandbox (Phase 1c)

Every paid build is **compiled and run** before it is delivered: install, schema check, temporary PostgreSQL, `db push`, seed,
`tsc`, `next build`, then every page and GET API route is opened. Failures are repaired by the Fixer agent (up to 5 rounds). A
build that does not pass is **not** marked DONE: the token is refunded and the code is kept as a draft.

| File | What it is |
| --- | --- |
| `runner.mjs` | The check itself. Plain Node, no dependencies. Runs on your machine (`VERIFY_SANDBOX=local`) or in the container. |
| `probes.mjs` | The live security attacks and the audit summary the runner uses (see the README of the studio, "Security gate"). Must be copied next to `runner.mjs`. |
| `journeys.mjs` | HTTP user journeys and logged-in attacks (see the README of the studio). Must be copied next to `runner.mjs`. |
| `browser.mjs` | The real-browser checks: a headless Chromium uses the site like a person. Needs `playwright-core`; without it the step is skipped ("no browser in this sandbox"). |
| `Dockerfile` | The container image: Node 22 + PostgreSQL + Chromium + `runner.mjs`, running as a normal user. |

## Choose where checks run (`VERIFY_SANDBOX`)

- `cloudrun` (**production**): every check runs in its own throw-away Cloud Run Job container in `asia-south1` (Mumbai).
- `local`: runs `runner.mjs` on the worker's machine. For development, CI and self-hosting. **Not isolated**: the generated code
  runs with the permissions of the worker's user. PostgreSQL is used if installed, otherwise the database steps are skipped
  (the result then says `degraded`).
- `off`: no check. Development only. In production the worker refuses to start without `VERIFY_SANDBOX`, unless you set
  `ALLOW_UNVERIFIED_BUILDS=1` (then every paid build carries a visible NOT VERIFIED notice).

## One-time setup for Cloud Run (Mumbai)

Run these once, in a terminal where `gcloud` is logged in to your project. Replace the first four values.

```bash
PROJECT=your-gcp-project-id
REGION=asia-south1
BUCKET=$PROJECT-build-verify
JOB=build-verify

gcloud config set project $PROJECT
gcloud services enable run.googleapis.com artifactregistry.googleapis.com cloudbuild.googleapis.com storage.googleapis.com

# 1. A bucket for the project going in and the report coming out (deleted after every check; the rule is a safety net),
#    and for the proof screenshots of passing builds (kept 90 days)
gcloud storage buckets create gs://$BUCKET --location=$REGION --uniform-bucket-level-access
echo '{"rule":[{"action":{"type":"Delete"},"condition":{"age":1,"matchesPrefix":["verify/"]}},{"action":{"type":"Delete"},"condition":{"age":90,"matchesPrefix":["proofs/"]}}]}' > lifecycle.json
gcloud storage buckets update gs://$BUCKET --lifecycle-file=lifecycle.json

# 2. Build the image (from this folder)
gcloud artifacts repositories create build-core --repository-format=docker --location=$REGION
gcloud builds submit --tag $REGION-docker.pkg.dev/$PROJECT/build-core/sandbox-runner sandbox/

# 3. Two service accounts: one is the identity INSIDE the container, one is what the worker uses to start checks
gcloud iam service-accounts create verify-runner --display-name "Build Core sandbox container"
gcloud iam service-accounts create verify-trigger --display-name "Build Core worker (starts checks)"
RUNNER_SA=verify-runner@$PROJECT.iam.gserviceaccount.com
TRIGGER_SA=verify-trigger@$PROJECT.iam.gserviceaccount.com
gcloud storage buckets add-iam-policy-binding gs://$BUCKET --member=serviceAccount:$RUNNER_SA --role=roles/storage.objectUser
gcloud storage buckets add-iam-policy-binding gs://$BUCKET --member=serviceAccount:$TRIGGER_SA --role=roles/storage.objectAdmin

# 4. The job: 4 CPU / 8 GiB (next build needs memory; /tmp is memory in Cloud Run), 20 minutes, no automatic retries
gcloud run jobs create $JOB --region $REGION \
  --image $REGION-docker.pkg.dev/$PROJECT/build-core/sandbox-runner \
  --service-account $RUNNER_SA --cpu 4 --memory 8Gi --task-timeout 1200s \
  --max-retries 0 --tasks 1 --execution-environment gen2

# 5. The worker may start this one job (with overrides) and watch its executions, nothing else
gcloud run jobs add-iam-policy-binding $JOB --region $REGION --member=serviceAccount:$TRIGGER_SA --role=roles/run.developer

# 6. A key for the worker (it goes into the worker's environment, e.g. on Render). Treat it like a password.
gcloud iam service-accounts keys create key.json --iam-account $TRIGGER_SA
base64 -w0 key.json      # on Windows PowerShell: [Convert]::ToBase64String([IO.File]::ReadAllBytes("key.json"))
```

Then set on the **worker** (Render) and, to test from your own machine, in `.env`:

```
VERIFY_SANDBOX=cloudrun
GCP_PROJECT=your-gcp-project-id
GCP_REGION=asia-south1
CLOUD_RUN_JOB=build-verify
VERIFY_BUCKET=your-gcp-project-id-build-verify
GCP_SERVICE_ACCOUNT_JSON=<the base64 text from step 6>
```

### Check it works (do this before the first real build)

```bash
npm run sandbox:check
```

It sends a small sample project through your Cloud Run job and prints every step. It must end with
`OK: everything passed, including the database steps.` If it does not, the message says which part is wrong (a 403 names the
roles to check; a 404 names the settings to check). If you get a `403` about acting as the service account, also run:
`gcloud iam service-accounts add-iam-policy-binding $RUNNER_SA --member=serviceAccount:$TRIGGER_SA --role=roles/iam.serviceAccountUser`.

**What has and has not been proven:** the runner, the error parsing, the repair loop and the Cloud Run request flow are tested
here (the Google API is simulated). That the real Google services accept these requests, that PostgreSQL starts inside the
Cloud Run container (`gen2` is used for full Linux compatibility), and that the image builds, is proven by `npm run
sandbox:check` and by the `sandbox-image` job in CI. Run the check once; it is the real proof.

## What a check runs

install, `npm audit`, schema guard, `prisma validate` / `generate`, a temporary PostgreSQL, `db push`, seed, `tsc`, `next build`, then with
the production server running: every page and GET API (smoke), the **user journeys and logged-in attacks** (`journeys.mjs`, only with the
database), the **real-browser checks** (`browser.mjs`, only with the database and Chromium, at most 90 seconds), and the anonymous **security probes** (`probes.mjs`). The image must contain `psql` (it comes with the `postgresql` package): the
journeys use it to add a test product and a password-reset token. A project file may say `"checks": { "journeys": false }`; only the small
compile-test samples in CI do (they are not complete sites). The studio never sends it.

### The browser in the image

`playwright-core` is pinned in the `Dockerfile` (1.66.1), and that version downloads exactly one Chromium build, so both are fixed. To
raise it, change that one number and let the `sandbox-image` CI job prove the new image. The build runs `node browser.mjs --check`, so an
image whose browser does not start is never produced.

**The image gets bigger**: the headless Chromium, its system libraries and `playwright-core` are added to it. The CI job prints the real size
in its step "Image size". A bigger image makes the first start of a new Cloud Run container a little slower; nothing else changes.

**After updating this folder, build the image again and update the job**, or Cloud Run keeps running the old one (old images have no
browser; the studio then does not expect browser results):

```bash
gcloud builds submit --tag $REGION-docker.pkg.dev/$PROJECT/build-core/sandbox-runner sandbox/
gcloud run jobs update $JOB --region $REGION --image $REGION-docker.pkg.dev/$PROJECT/build-core/sandbox-runner
```

## Security of the check

The generated project is untrusted code. The runner: gives it a minimal environment (none of the runner's own variables),
runs `npm install --ignore-scripts` (no package can execute code while installing), refuses a Prisma schema whose `generator`
could run an arbitrary command or whose datasource is not the temporary database, uses a fresh database and a fresh directory
per check, and kills the whole process tree on timeout. In Cloud Run each check is a separate container that is deleted
afterwards (that is why Chromium may run there with `--no-sandbox`, set only in the `Dockerfile`; the browser can open nothing but the site
under test), with a service account that can only touch the one bucket. Locally, none of this isolates it from the machine.
