# The service image. backend/ is the build context: cd backend && docker build -t tz-ps-http .
FROM ghcr.io/astral-sh/uv:python3.11-bookworm-slim

WORKDIR /app
COPY . /app

# --package selects the API member; its pypsa extra adds the solver. The DBOS runtime
# is a core dependency, so it needs no extra. --frozen needs uv.lock in sync.
RUN uv sync --frozen --no-dev --package tz-ps-http --extra pypsa --extra osemosys

# Run the console script straight from the synced venv: `uv run` would sync again at
# container start, reinstalling the dev group this image dropped. The image ships its
# own config file; individual env vars do not override it.
ENV PATH="/app/.venv/bin:$PATH" \
    TZ_PS_COMPOSER_CONFIG=/app/deploy/config.json
EXPOSE 8080

CMD ["tz-ps-http"]
