# agent-box

The image a live box runs ([spec 0058](../../docs/specs/0058-usable-agent-boxes-image-token-tty-and-watch.md)), and its optional read-only watch sidecar. A live box is a Kubernetes Job that loop-engine's `box_runner.py` builds in namespace `hub-agents`; it is not the agent box, the platform's jumpbox VM ([the glossary](../../docs/glossary.md)). Nothing in this folder calls a cluster. How to build and test it: [the runbook](../../docs/runbooks/build-and-test-agent-box.md).

| File | What it is |
|---|---|
| `Dockerfile` | The box: the platform's pinned `python:3.12.12-slim-bookworm` with bash, git, curl, jq, ripgrep, openssh-client, CA certificates and tini; user `agent`, UID and GID 1000; `HOME=/workspace`; no secret |
| `Dockerfile.playwright` | Headless Playwright Chromium runtime (#3, [spec 0109](../../docs/specs/0109-swappable-screen-packs-four-core-slots-and-agent-box-playwright.md)): companion image with `PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright`, UID/GID 1000, read-only rootfs compatible, zero baked-in secrets |
| `agent-box-entrypoint.sh` | `/usr/local/bin/agent-box-entrypoint`: keeps the box alive until SIGTERM (exit 0), sends the box token's heartbeat when one is mounted, `--self-check [--expect-read-only]` prints the tool inventory and `playwright: ready\|absent`, `--shell` is the terminal's login shell, its transcript in `$HUB_WATCH_DIR` for the sidecar |
| `Dockerfile.watch` | The watch sidecar: ttyd 1.7.7's static release, checked by sha256 (`fetch-ttyd.py`), UID 1000 |
| `agent-box-watch.sh` | `/usr/local/bin/agent-box-watch`: ttyd read-only on `127.0.0.1:7681`, following the transcript; refuses any other bind |
| `fetch-ttyd.py` | The build stage's fetch of ttyd, pinned by version and sha256 per architecture |

The image's environment names paths only: `HUB_BOX_TOKEN_FILE` (`/var/run/secrets/central-hub/box-token`, a read-only projected file loop-engine mounts when box tokens are on) and `HUB_WATCH_DIR` (`/var/run/hub-watch`). The Job adds `HUB_AGENT_ID`, `HUB_BOX_ID` and `HUB_LOOP_ENGINE_URL`; `HUB_BOX_HEARTBEAT_SECONDS` may be set too (default 60; 0 turns the heartbeat off).

CI's `agent-box` job builds both images and never pushes them. Publishing them, and naming their digests in loop-engine's `LOOP_ENGINE_BOX_IMAGE` and `LOOP_ENGINE_BOX_WATCH_IMAGE`, is the platform's change.
