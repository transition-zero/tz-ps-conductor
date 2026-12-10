# Build from the repository root: docker build -t tz-ps-conductor .
# DATABASE chooses the warehouse's database: --build-arg DATABASE=postgresql.
# VERSION is stamped into the wheel; CI passes --build-arg VERSION=0.0.0+pr<number>.<sha>.

FROM node:26-trixie-slim@sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389 AS frontend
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
COPY backend/ci_scripts/licence_texts backend/ci_scripts/licence_texts
RUN make -C frontend install
RUN make bundle

FROM ghcr.io/astral-sh/uv:0.13.13-python3.13-trixie-slim@sha256:9e39bc6371dd6bbbff46f98f7228ad4aa0ba50a4082055908b4344f205c49e00 AS wheel
RUN apt-get update \
    && apt-get install -y --no-install-recommends make \
    && rm -rf /var/lib/apt/lists/*
ENV UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never
WORKDIR /src
COPY backend backend
# The staged release project takes a copy of each, so the wheel carries them all.
COPY LICENSE NOTICE ./
COPY LICENSES/MIT.txt LICENSES/MIT.txt
COPY --from=frontend /src/backend/libs/tz_ps_app/src/tz_ps_app/static backend/libs/tz_ps_app/src/tz_ps_app/static
# `make release` reaches the backend through `uv run`, which would rewrite a stale lock
# rather than fail on it.
RUN cd backend && uv sync --locked
RUN make -C backend release-manifest-check
ARG VERSION=0.0.0+local
RUN make -C backend release VERSION="$VERSION"

FROM python:3.13-slim-trixie@sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7
LABEL org.opencontainers.image.licenses="Apache-2.0" \
      org.opencontainers.image.source="https://github.com/transition-zero/tz-ps-conductor" \
      org.opencontainers.image.vendor="TransitionZero"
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
RUN groupadd --system --gid 10001 conductor \
    && useradd --system --uid 10001 --gid 10001 --create-home conductor \
    && mkdir /data \
    && chown 10001:10001 /data
COPY --from=wheel /src/backend/build/release/dist/ /tmp/dist/
# The wheel installs the git database by default, so only another database names an extra.
RUN extra=""; \
    if [ "$DATABASE" != git ]; then extra="[$DATABASE]"; fi; \
    pip install --no-cache-dir --disable-pip-version-check "$(ls /tmp/dist/*.whl)$extra" \
    && rm -rf /tmp/dist
COPY deploy /app/deploy
COPY LICENSE NOTICE /app/
# Read from the environment just installed, so it lists what this DATABASE variant holds,
# and the Debian packages the base image installed.
RUN --mount=type=bind,source=backend/ci_scripts,target=/tmp/ci_scripts \
    --mount=type=bind,from=frontend,source=/src/frontend/dist,target=/tmp/frontend \
    python -I /tmp/ci_scripts/write_third_party_notices.py \
        --output /app/THIRD_PARTY_NOTICES.txt \
        --include /tmp/frontend/THIRD_PARTY_NOTICES.txt \
        --debian-packages
ENV TZ_PS_CONDUCTOR_CONFIG=/app/deploy/config.${DATABASE}.json \
    PYTHONUNBUFFERED=1
VOLUME ["/data"]
USER 10001:10001
# A PostgreSQL warehouse's handovers load this extension, which DuckDB keeps under the home folder of the user that runs it.
RUN if [ "$DATABASE" = postgresql ]; then \
        python -c "import duckdb; duckdb.connect().execute('INSTALL postgres')"; \
    fi
EXPOSE 8080
EXPOSE 8081
ENTRYPOINT ["/app/deploy/entrypoint.sh"]
