# The agent box (spec 0058): the image a box's Job runs in place of a stock Python image and `sleep 1800`.
# Real tools for an agent (git, bash, curl, jq, ripgrep, python3, ssh, CA certificates) and an entrypoint that keeps
# the container alive, stops cleanly on SIGTERM and prints its tool inventory on --self-check.
# The base is the platform's stock Python image, pinned by digest (spec 0004 rule 4), the same one loop-engine and
# hub-mcp already run on c1's nodes. Debian's packages come from that release's archive; nothing else is fetched.
# Non-root (UID and GID 1000), no secret baked in, and fit for a read-only root filesystem: the only writable paths a
# box needs are /workspace and /tmp, which the Job mounts as emptyDir volumes (box_runner.py).
FROM docker.io/library/python:3.12.12-slim-bookworm@sha256:593bd06efe90efa80dc4eee3948be7c0fde4134606dd40d8dd8dbcade98e669c

RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
        bash ca-certificates curl git jq openssh-client ripgrep tini; \
    rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/*.deb; \
    groupadd --gid 1000 agent; \
    useradd --uid 1000 --gid 1000 --home-dir /workspace --no-create-home --shell /bin/bash agent; \
    mkdir -p /workspace /var/run/hub-watch /var/run/secrets/central-hub; \
    chown 1000:1000 /workspace /var/run/hub-watch; \
    chmod 0755 /var/run/secrets/central-hub

COPY --chmod=0755 agent-box-entrypoint.sh /usr/local/bin/agent-box-entrypoint

# HOME is the workspace, so git, ssh and the shell write nowhere else; no proxy, token or key is set here.
ENV HOME=/workspace \
    HUB_BOX_TOKEN_FILE=/var/run/secrets/central-hub/box-token \
    HUB_WATCH_DIR=/var/run/hub-watch \
    LANG=C.UTF-8

USER 1000:1000
WORKDIR /workspace
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/agent-box-entrypoint"]
