# Build from the repository root: docker build -t tz-ps-composer .
# VERSION is stamped into the wheel; CI passes --build-arg VERSION=0.0.0+pr<number>.<sha>.
# The Sienna image is a second target, built from the same checkout:
#   docker build --target sienna -t tz-ps-composer:<wheel version>-sienna .

FROM node:22-trixie-slim@sha256:b26b04c123d9ff8ab646ceb18b9d75a1173acf64b9a401094b906d27b29338d4 AS frontend
RUN apt-get update \
    && apt-get install -y --no-install-recommends make \
    && rm -rf /var/lib/apt/lists/*
RUN npm install -g pnpm@12.4.1
# With CI set, pnpm refuses a lockfile out of step with package.json rather than rewriting it.
ENV CI=true
WORKDIR /src
COPY Makefile ./
COPY contracts contracts
COPY frontend frontend
RUN make -C frontend install
RUN make bundle

FROM ghcr.io/astral-sh/uv:0.12.19-python3.13-trixie-slim@sha256:aba5f865793af9275ceaa06d30935dfc6db8b81969c9fb099b0ebca6396b189e AS wheel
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
# Without git on the path, a config that leaves warehouse_kind unset quietly falls back
# to the non-versioned warehouse.
RUN apt-get update \
    && apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/*
# The warehouse is a repository at /data itself, so both entries are needed. git refuses
# a repository another user owns ("dubious ownership"), as a host folder can be.
RUN git config --system --add safe.directory /data \
    && git config --system --add safe.directory '/data/*'
# A fixed UID, so a host folder mounted at /data can be given to it (chown 10001).
RUN groupadd --system --gid 10001 composer \
    && useradd --system --uid 10001 --gid 10001 --create-home composer \
    && mkdir /data \
    && chown 10001:10001 /data
COPY deploy /app/deploy
ENV TZ_PS_COMPOSER_CONFIG=/app/deploy/config.json \
    PYTHONUNBUFFERED=1
VOLUME ["/data"]
EXPOSE 8080

# The Sienna runtime's Julia project, instantiated from its committed manifests. The Julia
# image is pinned by digest, which is the checked download of Julia here; its version must
# be the one backend/runtimes/sienna/pins.toml names.
FROM julia:1.13.2-trixie@sha256:76f69113719a53d3b5b4fc57fb33e6a112b28ab81b7bdcdb7af1dd7fbfa73f0e AS sienna-instantiate
ENV JULIA_DEPOT_PATH=/home/composer/tz-ps-composer/runtimes/sienna/depot
COPY backend/runtimes/sienna /app/backend/runtimes/sienna
RUN julia --startup-file=no --project=/app/backend/runtimes/sienna -e 'using Pkg; Pkg.instantiate()' \
    && julia --startup-file=no --project=/app/backend/runtimes/sienna/sysimage -e 'using Pkg; Pkg.instantiate()'

# PackageCompiler links the sysimage with a C compiler. The stamp is the manifest's SHA-256,
# which the solver compares before it counts the runtime as provisioned.
FROM sienna-instantiate AS sienna-sysimage
RUN apt-get update \
    && apt-get install -y --no-install-recommends gcc libc6-dev \
    && rm -rf /var/lib/apt/lists/*
RUN mkdir -p /home/composer/tz-ps-composer/runtimes/sienna/sysimage \
    && JULIA_LOAD_PATH=@:/app/backend/runtimes/sienna/sysimage:@stdlib \
        julia --startup-file=no --project=/app/backend/runtimes/sienna \
        /app/backend/runtimes/sienna/build_sysimage.jl \
        /home/composer/tz-ps-composer/runtimes/sienna/sysimage/sienna.so \
    && sha256sum /app/backend/runtimes/sienna/Manifest.toml | cut -d ' ' -f 1 \
        > /home/composer/tz-ps-composer/runtimes/sienna/sysimage/manifest.sha256

# Composer from the checkout, with the Sienna extra, because the Sienna packages are not in
# the wheel. The packages are installed in place, so the solver finds the Julia project
# beside them in backend/runtimes/sienna.
FROM runtime-base AS sienna
COPY --from=wheel /usr/local/bin/uv /usr/local/bin/uv
ENV UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    UV_PROJECT_ENVIRONMENT=/app/venv
COPY backend /app/backend
COPY --from=frontend /src/backend/libs/tz_ps_app/src/tz_ps_app/static /app/backend/libs/tz_ps_app/src/tz_ps_app/static
RUN cd /app/backend \
    && uv sync --locked --no-dev --package tz-ps-http --extra pypsa --extra sienna \
    && uv pip install --python /app/venv --no-deps -e libs/tz_ps_app
COPY --from=sienna-sysimage /home/composer/tz-ps-composer/runtimes/sienna/depot /home/composer/tz-ps-composer/runtimes/sienna/depot
COPY --from=sienna-sysimage /home/composer/tz-ps-composer/runtimes/sienna/sysimage /home/composer/tz-ps-composer/runtimes/sienna/sysimage
COPY --from=sienna-instantiate /usr/local/julia /home/composer/tz-ps-composer/runtimes/sienna/julia/julia-1.13.2
ENV PATH=/app/venv/bin:$PATH
USER 10001:10001
ENTRYPOINT ["/app/deploy/entrypoint.sh"]

FROM runtime-base
COPY --from=wheel /src/backend/build/release/dist/ /tmp/dist/
RUN pip install --no-cache-dir --disable-pip-version-check /tmp/dist/*.whl \
    && rm -rf /tmp/dist
USER 10001:10001
ENTRYPOINT ["/app/deploy/entrypoint.sh"]
