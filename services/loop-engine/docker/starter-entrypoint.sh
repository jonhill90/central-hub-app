#!/bin/sh
# Starter Hub: create the SQLite checkpoint file on first start (serve never creates it), then serve with the bundled graphs.
set -eu
: "${LOOP_ENGINE_TOKEN:?LOOP_ENGINE_TOKEN must be set}"
python -c "from loop_engine.checkpoint import CheckpointStore; CheckpointStore('/data/loop.db').close()"
exec python -m loop_engine serve --db /data/loop.db --host 0.0.0.0 --port 8090 \
  --bearer-token-env LOOP_ENGINE_TOKEN --graphs-dir /app/graphs
