#!/bin/sh
# Starter Hub: hub-mcp refuses unauthenticated HTTP off loopback, so it listens on 127.0.0.1:8081 and tcp_forward.py
# exposes it on 0.0.0.0:8080, requiring the HUB_MCP_TOKEN bearer token: other containers can reach that port.
set -eu
: "${HUB_MCP_TOKEN:?HUB_MCP_TOKEN must be set}"
: "${HUB_MCP_LOOP_API_TOKEN:?HUB_MCP_LOOP_API_TOKEN must be set}"
if [ "$HUB_MCP_TOKEN" = "$HUB_MCP_LOOP_API_TOKEN" ]; then
  echo "HUB_MCP_TOKEN must differ from LOOP_ENGINE_TOKEN (loop-engine holds that one)" >&2
  exit 1
fi
umask 077
printf '%s' "$HUB_MCP_LOOP_API_TOKEN" > /tmp/loop-api-token
unset HUB_MCP_LOOP_API_TOKEN
export HUB_MCP_LOOP_API_TOKEN_FILE=/tmp/loop-api-token
python /app/docker/tcp_forward.py 0.0.0.0:8080 127.0.0.1:8081 &
unset HUB_MCP_TOKEN
exec python -m hub_mcp --transport streamable-http --host 127.0.0.1 --port 8081 --allow-insecure-local
