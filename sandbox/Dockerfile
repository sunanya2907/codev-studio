# Build sandbox image: Node + PostgreSQL + Chromium + the runner. One container = one check of one generated project, then it is gone.
# Build:  gcloud builds submit --tag REGION-docker.pkg.dev/PROJECT/build-core/sandbox-runner sandbox/     (see sandbox/README.md)
FROM node:22-bookworm-slim

# PostgreSQL for the temporary database (the runner starts it from the user's own directory: initdb refuses to run as root)
RUN apt-get update \
 && apt-get install -y --no-install-recommends postgresql postgresql-contrib ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# a normal user: the generated project is untrusted code and must not run as root
RUN useradd --create-home --uid 10001 runner
WORKDIR /opt/runner

# A real browser for browser.mjs. playwright-core is pinned, and every version of it downloads exactly one Chromium build, so both are
# fixed. "--only-shell" = the small headless Chromium; "--with-deps" = the system libraries it needs. Never part of a generated project.
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
RUN npm install --no-save --no-audit --no-fund --ignore-scripts playwright-core@1.66.1 \
 && node node_modules/playwright-core/cli.js install --with-deps --only-shell chromium \
 && rm -rf /var/lib/apt/lists/* /root/.npm

COPY runner.mjs probes.mjs journeys.mjs browser.mjs ./

USER runner
# RUNNER_BROWSER_NO_SANDBOX: Chromium's own sandbox needs kernel rights that a normal user does not get in a container. The container
# itself is the isolation here (one check, then it is deleted). Never set this on a real machine.
ENV RUNNER_TMP=/tmp NEXT_TELEMETRY_DISABLED=1 RUNNER_BROWSER_NO_SANDBOX=1
# the image must not exist without a browser that really starts
RUN node browser.mjs --check
# Input and output come from RUNNER_IN_URI / RUNNER_OUT_URI (Cloud Storage), set per execution by the studio.
CMD ["node", "/opt/runner/runner.mjs"]
