#!/bin/sh
# Starter Hub: hub-mcp refuses unauthenticated HTTP off loopback, so it listens on 127.0.0.1:8081 and tcp_forward.py
# exposes it on 0.0.0.0:8080 inside the container; compose publishes that port on the host's 127.0.0.1 only.
set -eu
: "${HUB_MCP_LOOP_API_TOKEN:?HUB_MCP_LOOP_API_TOKEN must be set}"
umask 077
printf '%s' "$HUB_MCP_LOOP_API_TOKEN" > /tmp/loop-api-token
unset HUB_MCP_LOOP_API_TOKEN
export HUB_MCP_LOOP_API_TOKEN_FILE=/tmp/loop-api-token
python /app/docker/tcp_forward.py 0.0.0.0:8080 127.0.0.1:8081 &
exec python -m hub_mcp --transport streamable-http --host 127.0.0.1 --port 8081 --allow-insecure-local
