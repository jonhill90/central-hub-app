# loop-engine for the Starter Hub (compose.starter.yaml): SQLite checkpoint store, non-root, base pinned by digest.
FROM docker.io/library/python:3.12.12-slim-bookworm@sha256:593bd06efe90efa80dc4eee3948be7c0fde4134606dd40d8dd8dbcade98e669c
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PYTHONPATH=/app/src
WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir --require-hashes -r requirements.txt
COPY src ./src
COPY graphs ./graphs
COPY schemas ./schemas
COPY sql ./sql
COPY packs ./packs
COPY preferences.yaml ./
COPY --chmod=0755 docker/starter-entrypoint.sh /app/docker/starter-entrypoint.sh
RUN useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin hub \
    && mkdir /data && chown 10001:10001 /data
USER 10001
VOLUME /data
EXPOSE 8090
ENTRYPOINT ["/app/docker/starter-entrypoint.sh"]
