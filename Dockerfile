# Build from the repository root: docker build -t tz-ps-composer .
# DATABASE chooses the warehouse's database: --build-arg DATABASE=postgresql.
# VERSION is stamped into the wheel; CI passes --build-arg VERSION=0.0.0+pr<number>.<sha>.
# The Sienna image is a second target, built from the same checkout:
#   docker build --target sienna -t tz-ps-composer:<wheel version>-sienna .

# The digest is the one backend/runtimes/sienna/pins.toml names; change both together.
ARG SIENNA_RUNTIME=ghcr.io/transition-zero/tz-ps-composer/sienna-runtime@sha256:21900e5675424d9a4edcaa7618e48d7841120d1e8df4280ce83810711d62f792

FROM node:24-trixie-slim@sha256:0820eaa85e07d0490446dd01d14707e17e6108a36988cf374899cd057eb3812d AS frontend
RUN apt-get update \
    && apt-get install -y --no-install-recommends make \
    && rm -rf /var/lib/apt/lists/*
RUN npm install -g pnpm@12.4.1
# With CI set, pnpm refuses a lockfile out of step with package.json rather than rewriting it.
ENV CI=true
WORKDIR /src
COPY Makefile ./
COPY contracts contracts
COPY frontend-sdk frontend-sdk
COPY frontend frontend
RUN make -C frontend install
RUN make bundle

FROM ghcr.io/astral-sh/uv:0.13.1-python3.13-trixie-slim@sha256:7dd72af08bdef012fdf433082190d2b5133a96b6a43aca0bb71c2aa793e47e20 AS wheel
RUN apt-get update \
    && apt-get install -y --no-install-recommends make \
    && rm -rf /var/lib/apt/lists/*
ENV UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never
WORKDIR /src
COPY backend backend
COPY --from=frontend /src/backend/libs/tz_ps_app/src/tz_ps_app/static backend/libs/tz_ps_app/src/tz_ps_app/static
# `make release` reaches the backend through `uv run`, which would rewrite a stale lock
# rather than fail on it.
RUN cd backend && uv sync --locked
RUN make -C backend release-manifest-check
ARG VERSION=0.0.0+local
RUN make -C backend release VERSION="$VERSION"

FROM python:3.13-slim-trixie@sha256:8296499feed1c18bd8064c279d45e2a1b4b6be586f8b9e16dcf2aaf843480d88 AS runtime-base
# The warehouse's database, and the only one the image installs: git (the default) or
# postgresql. A postgresql image runs only with a config that names its
# storage.warehouse_settings.url.
ARG DATABASE=git
RUN case "$DATABASE" in \
        git | postgresql) ;; \
        *) echo "DATABASE must be 'git' or 'postgresql', not '$DATABASE'" >&2; exit 64 ;; \
    esac
# Without git on the path, a config that leaves warehouse_kind unset quietly falls back
# to the non-versioned warehouse.
RUN if [ "$DATABASE" = git ]; then \
        apt-get update \
        && apt-get install -y --no-install-recommends git \
        && rm -rf /var/lib/apt/lists/*; \
    fi
# The warehouse is a repository at /data itself, so both entries are needed. git refuses
# a repository another user owns ("dubious ownership"), as a host folder can be.
RUN if [ "$DATABASE" = git ]; then \
        git config --system --add safe.directory /data \
        && git config --system --add safe.directory '/data/*'; \
    fi
# A fixed UID, so a host folder mounted at /data can be given to it (chown 10001).
RUN groupadd --system --gid 10001 composer \
    && useradd --system --uid 10001 --gid 10001 --create-home composer \
    && mkdir /data \
    && chown 10001:10001 /data
COPY deploy /app/deploy
ENV TZ_PS_COMPOSER_CONFIG=/app/deploy/config.${DATABASE}.json \
    PYTHONUNBUFFERED=1
VOLUME ["/data"]
EXPOSE 8080

# The Sienna solver runtime, built by the sienna-runtime workflow from
# backend/runtimes/sienna/Containerfile.
FROM ${SIENNA_RUNTIME} AS sienna-runtime

# Composer from the checkout, with the Sienna extra, because the Sienna packages are not in
# the wheel. The packages are installed in place, so the solver finds the Julia project
# beside them in backend/runtimes/sienna.
FROM runtime-base AS sienna
ARG DATABASE=git
COPY --from=wheel /usr/local/bin/uv /usr/local/bin/uv
ENV UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    UV_PROJECT_ENVIRONMENT=/app/venv
COPY backend /app/backend
COPY --from=frontend /src/backend/libs/tz_ps_app/src/tz_ps_app/static /app/backend/libs/tz_ps_app/src/tz_ps_app/static
RUN cd /app/backend \
    && uv sync --locked --no-dev --package tz-ps-http --extra pypsa --extra "$DATABASE" --extra sienna \
    && uv pip install --python /app/venv --no-deps -e libs/tz_ps_app
COPY --from=sienna-runtime /usr/local/julia /usr/local/julia
COPY --from=sienna-runtime /opt/sienna/depot /opt/sienna/depot
ENV PATH=/app/venv/bin:/usr/local/julia/bin:$PATH \
    JULIA_DEPOT_PATH=/opt/sienna/depot
USER 10001:10001
# A PostgreSQL warehouse's handovers load this extension, which DuckDB keeps under the home folder of the user that runs it.
RUN if [ "$DATABASE" = postgresql ]; then \
        python -c "import duckdb; duckdb.connect().execute('INSTALL postgres')"; \
    fi
ENTRYPOINT ["/app/deploy/entrypoint.sh"]

FROM runtime-base
ARG DATABASE=git
COPY --from=wheel /src/backend/build/release/dist/ /tmp/dist/
# The wheel installs the git database by default, so only another database names an extra.
RUN extra=""; \
    if [ "$DATABASE" != git ]; then extra="[$DATABASE]"; fi; \
    pip install --no-cache-dir --disable-pip-version-check "$(ls /tmp/dist/*.whl)$extra" \
    && rm -rf /tmp/dist
USER 10001:10001
# A PostgreSQL warehouse's handovers load this extension, which DuckDB keeps under the home folder of the user that runs it.
RUN if [ "$DATABASE" = postgresql ]; then \
        python -c "import duckdb; duckdb.connect().execute('INSTALL postgres')"; \
    fi
ENTRYPOINT ["/app/deploy/entrypoint.sh"]
