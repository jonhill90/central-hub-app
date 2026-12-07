---
id: RB-build-and-test-agent-box
kind: runbook
title: Build and test the agent-box image and its watch sidecar
status: draft
created: 2026-12-06
updated: 2026-12-06
mode: manual
trigger: before opening a pull request that touches services/agent-box, or when CI's agent-box job fails and you want to see it locally
runner: anyone with a checkout and Docker, the owner or an agent lane
outcome: both images are built from their pinned base, the box's self-check passes as UID 1000 on a read-only root, its tools do real work, SIGTERM stops it cleanly, and the watch sidecar listens on 127.0.0.1:7681 only and refuses any other bind, the same checks as CI's agent-box job
needs: Docker with BuildKit (Docker 23 or later), network access to Debian's archive and to github.com for ttyd's release
private-values: []
files: [services/agent-box/Dockerfile, services/agent-box/Dockerfile.watch, services/agent-box/agent-box-entrypoint.sh, services/agent-box/agent-box-watch.sh, services/agent-box/fetch-ttyd.py, .github/workflows/ci.yml]
last-tested: "2026-12-06, builder lane (spec 0058): step 1 and fetch-ttyd.py's download and sha256 check for amd64 and arm64 on a macOS checkout; steps 2 to 6 need a Docker daemon, which that machine did not have, and CI's agent-box job runs them on every pull request"
superseded-by:
---

# Build and test the agent-box image and its watch sidecar

The agent box (`services/agent-box/`, [spec 0058](../specs/0058-usable-agent-boxes-image-token-tty-and-watch.md)) is the image an agent's Kubernetes Job runs, and `Dockerfile.watch` is its optional, read-only watch sidecar. It builds and tests from its own folder and reads no other service's files ([AGENTS.md](../../AGENTS.md) rule 9). The steps are the checks of CI's `agent-box` job ([`ci.yml`](../../.github/workflows/ci.yml)), in the same order. Neither image is pushed anywhere.

## Prerequisites

- `docker version` shows a server, and `docker buildx version` works (the Dockerfiles use `COPY --chmod`, which needs BuildKit).
- Every command below runs in `services/agent-box/`: `cd services/agent-box`.
- Nothing here needs a secret. The box token is mounted only by loop-engine at launch; here the self-check says `box token: absent`.

## Steps

1. **The scripts parse, and every base is pinned.**
   - why: a typo in an entrypoint fails only at run time, and rule 6 needs every base image pinned by digest.
   - run: `bash -n agent-box-entrypoint.sh && bash -n agent-box-watch.sh && python3 -I -m py_compile fetch-ttyd.py && grep -E '^FROM ' Dockerfile Dockerfile.watch`
   - expect: no error, and every `FROM` line ends in `@sha256:` and 64 hex digits (and `AS ttyd` for the fetch stage).
2. **Build the box and run its self-check on a read-only root.**
   - why: the image must carry the agent's tools and run as UID 1000 with nothing to write outside `/workspace` and `/tmp` (※ spec 0058, BOX-IMAGE).
   - run: `docker build -t agent-box:dev -f Dockerfile . && docker run --rm --read-only --tmpfs /tmp --tmpfs /workspace:mode=1777 --cap-drop ALL --security-opt no-new-privileges agent-box:dev --self-check --expect-read-only`
   - expect: a `tool:` line each for bash, git, curl, jq, rg, python3 and ssh, `user: uid=1000 gid=1000 (agent)`, `rootfs: read-only`, `box token: absent` and `self-check: ok`.
3. **The tools do real work.**
   - why: a binary that is there but broken (no CA store, no HOME) is not a tool.
   - run: `docker run --rm --read-only --tmpfs /tmp --tmpfs /workspace:mode=1777 --entrypoint bash agent-box:dev -c 'cd /workspace && git init -q r && cd r && echo needle > f && git -c user.email=x@example.invalid -c user.name=x add f && git -c user.email=x@example.invalid -c user.name=x commit -qm x && rg needle f && echo "{\"a\":1}" | jq .a && python3 -c "import ssl; ssl.create_default_context()" && curl --version | head -n 1'`
   - expect: `needle`, `1` and curl's version line.
4. **SIGTERM stops it at once.**
   - why: a Job's deletion sends SIGTERM; a box that ignores it waits out the grace period.
   - run: `docker run -d --name box-dev --read-only --tmpfs /tmp --tmpfs /workspace:mode=1777 agent-box:dev && sleep 2 && time docker stop box-dev && docker inspect -f '{{.State.ExitCode}}' box-dev && docker logs box-dev && docker rm box-dev`
   - expect: the stop takes about a second, exit code `0`, and the log shows `agent-box: ready` then `agent-box: stopping`.
5. **Build the watch sidecar.**
   - why: Debian bookworm has no ttyd package; the build stage fetches ttyd 1.7.7's static release and checks its sha256 (※ STD-0001's ttyd row).
   - run: `docker build -t agent-box-watch:dev -f Dockerfile.watch .`
   - expect: `fetch-ttyd: ttyd 1.7.7 (ttyd.x86_64) checked by sha256` (or `ttyd.aarch64`) in the build output.
6. **The sidecar binds loopback only.**
   - why: the watch must be reachable inside the pod and nowhere else (※ spec 0058, BOX-VNC).
   - run: `docker run -d --name watch-dev --read-only --tmpfs /tmp --cap-drop ALL agent-box-watch:dev && sleep 3 && docker exec watch-dev cat /proc/net/tcp && docker run --rm --network container:watch-dev --entrypoint curl agent-box:dev -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:7681/ && docker run --rm -e HUB_WATCH_BIND=0.0.0.0 agent-box-watch:dev; docker rm -f watch-dev`
   - expect: a listening line (state `0A`) for `0100007F:1E01` and none for `00000000:1E01`; `200` from beside it; and `refusing to bind 0.0.0.0` with a non-zero exit for the last run.

## If it fails

- **`COPY --chmod` is not understood:** BuildKit is off; set `DOCKER_BUILDKIT=1` or update Docker.
- **`fetch-ttyd: … has sha256 …, not the pinned …`:** the release file changed upstream. Do not change the pin to match. Check the release, then decide in a pull request whether to move to a new version, with its SHA256SUMS copied into `fetch-ttyd.py` and STD-0001's row.
- **`apt-get` cannot reach the archive:** the build needs Debian's mirrors; retry, or build where they are reachable.
- **ttyd's bind is not `0100007F`:** ttyd's `--interface` did not take the address; record the ttyd version and its log (`docker logs watch-dev`) on the pull request. Do not widen the bind.

## Cleanup

`docker rm -f box-dev watch-dev 2>/dev/null; docker rmi agent-box:dev agent-box-watch:dev`

## Afterwards

To use the image on a cluster, it must be pushed to a registry the nodes can pull from, and its digest named in loop-engine's `LOOP_ENGINE_BOX_IMAGE` (and the sidecar's in `LOOP_ENGINE_BOX_WATCH_IMAGE`). That is a platform change and the owner's gate ([spec 0058](../specs/0058-usable-agent-boxes-image-token-tty-and-watch.md), Not in scope).

## Related

- [Run and test loop-engine](run-and-test-loop-engine.md): the box token, terminal and watch relay are tested there (`tests/test_spec0058.py`).
- [The agent-box service's README](../../services/agent-box/README.md).
