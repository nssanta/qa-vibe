# Docker and deployment notes

[English overview](README.md) · [Обзор на русском](README_RU.md) · [Architecture](docs/ARCHITECTURE.md)

For the quickest evaluation, use **`npm run demo`**, which does not require Docker. For persistent local development, the recommended path runs Node.js on the host and uses Docker only for MongoDB:

```bash
npm ci
npm run install:browsers --workspace @qa/e2e
make local
```

Prerequisites: Node.js 24+, npm, Bash, `make`, `curl`, and a running Docker Engine. The panel is available at http://127.0.0.1:8091. Docker Desktop can provide the engine on macOS or Windows; use WSL2 for the shell-based commands on Windows.

## Local data and lifecycle

The helper uses the `qa-mongo-local` database container and stores application runtime outputs in configured local directories. Treat both MongoDB state and artifact/session files as persistent data when planning backups.

```bash
make local-down                  # Stop the host control plane
docker stop qa-mongo-local        # Stop MongoDB without removing the container
```

Do not remove the database container or its data as a routine troubleshooting step. Back up what you need first. A failed browser install or occupied port is not a reason to purge Docker's storage.

## Container deployment assets

The repository also includes deployment building blocks:

| Asset                        | Intended role                                                                                     |
| ---------------------------- | ------------------------------------------------------------------------------------------------- |
| `Dockerfile`                 | Combined Node.js control plane, panel, and Chromium runtime                                       |
| `Dockerfile.control`         | Separate control-plane image; review runtime dependencies and execution topology before use       |
| `Dockerfile.runner`          | Separate Playwright runner image; keep its browser version compatible with the workspace packages |
| `Dockerfile.fixture-sandbox` | Optional private broker for generated-file jobs                                                   |
| `docker-compose.yml`         | Local-container topology with MongoDB, control, and an opt-in fixture service                     |
| `docker-compose.dev.yaml`    | Environment-specific topology requiring external network and configuration                        |

These files are **deployment references, not a verified turnkey production configuration**. The normal control plane launches Playwright itself; merely adding a runner container does not move execution into it.

### Container networking requires an explicit boundary

Local access mode defaults to binding the control-plane process to `127.0.0.1`. Inside a container that address is the container's loopback, so publishing a Docker host port alone would not make it reachable. `QA_LISTEN_HOST` allows an explicit `127.0.0.1` or `0.0.0.0` bind override.

The local Compose topology sets `QA_LISTEN_HOST=0.0.0.0` **inside the container** while publishing only `127.0.0.1:8091:8091` **on the host**. This relies on the private container network and loopback-only host port as its access boundary. Local mode does not require a service token: never publish that combination to `0.0.0.0` on the host or an untrusted network. Do not use the all-interface local-mode override for a shared host installation.

For an intentional shared deployment:

1. Put an authenticated, TLS-enabled gateway in front of the service
2. Use `QA_PANEL_ACCESS_MODE=proxy` with a nonempty `INTERNAL_SECRET`
3. Have the gateway add `X-Internal-Secret` server-side for protected API and artifact requests; never expose it in frontend code or query strings
4. Keep control, MongoDB, and the fixture broker on a private network inaccessible to untrusted clients
5. Verify browser execution, run callbacks, artifacts, sessions, and graceful shutdown in the chosen topology

Proxy mode defaults to listening on all interfaces inside its environment, so its network and gateway boundary is essential. An internal secret by itself is not a complete user-authentication system.

## Configuration

- Provide test credentials through local configuration; never commit them. Supply your own test accounts and optional provider credentials using private deployment configuration
- `env.example` documents the control-plane variables. `packages/e2e/.env.example` documents target-test settings; do not treat a sample file as authorization to test a live product
- Use Docker Compose **2.24 or newer** for the local topology: its `packages/e2e/.env` file is optional (`required: false`). The separate environment-specific Compose file still requires `env.dev` and an existing external Docker network
- Set and preserve a valid `QA_VAULT_KEY` before storing real secrets. Keep a recoverable key backup separately from MongoDB
- Review `QA_DAILY_CRON` and stored schedules before startup. Do not enable scheduled target tests as an incidental part of deploying the panel
- Keep the Node.js and Playwright/browser versions in selected images aligned with the lockfile. `Dockerfile.runner` currently pins Playwright 1.62.0
- The combined `Dockerfile` builds both the catalog and panel. If you use a different image or execution topology, ensure its generated catalog is present and current

Before starting services, inspect the resolved configuration with `docker compose config`. Be aware that it can print secrets from environment files; do not paste the output into a public issue or chat.

## Optional fixture generation

The fixture broker creates constrained temporary Docker jobs for generated files. Individual jobs have no network, use a read-only root filesystem, run as a non-root user, and have resource limits.

Fixture generation is disabled by default: the service is behind the `fixtures` Compose profile and `QA_FIXTURE_SANDBOX_URL` defaults to empty. After reviewing the Docker-socket risk below, build the job image and explicitly enable both the profile and control-plane connection:

```bash
docker build -t qa-fixture-job:local-v8 packages/fixture-sandbox/job
QA_FIXTURE_SANDBOX_URL=http://fixture-sandbox:8092 \
  docker compose --profile fixtures up -d --build
```

Keep the same explicit profile and URL settings when recreating these services.

**The broker itself mounts `/var/run/docker.sock`.** This grants privileged control of the Docker daemon. Keep the broker private, review the host risk, and do not enable it merely to browse the panel or run ordinary browser checks. It is not part of the Node-based local demo.

## Persistence, updates, and backups

The local Compose reference uses a fixed project name, `qa-service`, with named volumes for MongoDB, artifacts, test assets, and auth state. Keeping the project name stable helps identify the same volumes across rebuilds; changing it may create a different set.

For a deployment you have configured and validated:

- Back up MongoDB, artifact/test-asset/session storage, and the vault key before upgrades
- Rebuild the image after code/dependency updates; restarting an old image does not apply source changes
- `docker compose down` normally retains named volumes; adding `-v` removes volumes and can permanently destroy data
- A healthy `/health` response proves HTTP liveness, not that browser execution or every integration is ready
- Review service logs locally and remove secrets or application data before sharing excerpts

## Troubleshooting without deleting data

| Symptom                                 | First check                                                                                                              |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Docker commands fail                    | `docker info`: confirm the engine is running and the current user can access it                                          |
| Port 8091 is occupied                   | Stop your previous demo/local instance or choose an explicitly configured alternate port                                 |
| Published container port is unreachable | Check the container bind address and the local/proxy access-mode boundary above                                          |
| Browser launch fails                    | Check installed browser binaries, host libraries, and available shared memory                                            |
| AI features are unavailable             | Confirm a provider connection/route or the required `QA_LLM_*` settings; model access is optional                        |
| Vault cannot decrypt an existing record | Restore the original configured key from its secure backup; do not generate a replacement and expect old data to decrypt |

Container and external-integration behavior must be verified in the environment where you intend to run it. The fixture-based platform tests do not constitute Docker deployment validation.
