# Build sandbox image: Node + PostgreSQL + the runner. One container = one check of one generated project, then it is gone.
# Build:  gcloud builds submit --tag REGION-docker.pkg.dev/PROJECT/build-core/sandbox-runner sandbox/     (see sandbox/README.md)
FROM node:22-bookworm-slim

# PostgreSQL for the temporary database (the runner starts it from the user's own directory: initdb refuses to run as root)
RUN apt-get update \
 && apt-get install -y --no-install-recommends postgresql postgresql-contrib ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# a normal user: the generated project is untrusted code and must not run as root
RUN useradd --create-home --uid 10001 runner
WORKDIR /opt/runner
COPY runner.mjs probes.mjs journeys.mjs ./

USER runner
ENV RUNNER_TMP=/tmp NEXT_TELEMETRY_DISABLED=1
# Input and output come from RUNNER_IN_URI / RUNNER_OUT_URI (Cloud Storage), set per execution by the studio.
CMD ["node", "/opt/runner/runner.mjs"]
