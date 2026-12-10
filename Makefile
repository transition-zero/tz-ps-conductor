.PHONY: install dev lint test check bundle e2e servers-stop docker-postgresql \
	docker-postgresql-stop seed-with-the-last-release

STATIC_DIR := backend/libs/tz_ps_app/src/tz_ps_app/static

# Set the whole repo up. The backend half also installs the shared git hook, so
# run this rather than either subproject's install on a fresh clone.
install:
	$(MAKE) -C backend install
	$(MAKE) -C frontend-sdk install
	$(MAKE) -C frontend install
	$(MAKE) -C desktop install

# The dev servers: backend on :8080 and frontend on :5173.
# The backend also serves /api/mcp when the config's mcp.enabled is true.
# The frontend proxies the API's paths to the backend, so use :5173; :8080 serves no
# app. `kill 0` takes down the whole process group, so Ctrl-C stops both.
dev:
	@trap 'kill 0' INT TERM; \
	$(MAKE) -C backend serve & \
	$(MAKE) -C frontend dev & \
	wait

# Stop the servers of both `dev` and `docker-postgresql`, so either can take ports 8080,
# 3000 and 5173 again. It leaves a port's holder alone when that process is not one of
# ours, and says so.
servers-stop:
	scripts/servers-stop.sh

# Every pre-commit hook, both sides included.
lint:
	$(MAKE) -C backend lint
	$(MAKE) -C frontend-sdk lint
	$(MAKE) -C frontend lint
	$(MAKE) -C desktop lint

test:
	$(MAKE) -C backend test
	$(MAKE) -C frontend-sdk test
	$(MAKE) -C frontend test
	$(MAKE) -C desktop test

# Neither of these has a backend counterpart: mypy runs as a pre-commit hook, so
# `lint` covers it, and `bundle` below only copies this build into the backend
# package, which `check` does not need. The build is a gate rather than a
# by-product - an import can resolve for tsc and vitest and still fail the bundler.
check: lint test
	$(MAKE) -C frontend-sdk drift
	$(MAKE) -C frontend-sdk lock-check
	$(MAKE) -C frontend-sdk typecheck
	$(MAKE) -C frontend typecheck
	$(MAKE) -C frontend build
	$(MAKE) -C frontend mocks-check
	$(MAKE) -C desktop typecheck
	$(MAKE) -C desktop build

# The built frontend, copied into tz_ps_app so it serves the app and the API from one
# origin.
bundle:
	$(MAKE) -C frontend build
	rm -rf $(STATIC_DIR)
	mkdir -p $(STATIC_DIR)
	cp -R frontend/dist/. $(STATIC_DIR)/

# Not part of `check`: it needs a browser, and starts a backend and `vite preview`.
e2e:
	$(MAKE) -C frontend e2e

# The PostgreSQL image on :8080, against a PostgreSQL container that keeps its files in
# POSTGRES_DATA (default .context/postgres). The stop target keeps that folder.
docker-postgresql:
	scripts/docker-postgresql.sh start

docker-postgresql-stop:
	scripts/docker-postgresql.sh stop

# A storage root the last published release filled, to open with this checkout's code.
# WORK keeps the wheel and the virtualenv under the release's repository and tag, so a
# second kind reuses both. The recipe removes this kind's root and the pinned release
# first, because the script refuses a root that already holds a project, so the target
# always fills a new root from the newest release. RELEASE=full fills one from the newest
# full release instead, when a pre-release is newer. A POSTGRESQL run needs
# SEED_DATABASE_URL, an empty database as an asyncpg url, which the recipe does not print.
# backend/tests/test_reading_the_last_release_data.py calls the same script, and the
# reads-the-last-release-data job of nightly-release.yml and of release.yml runs those
# tests.
WORK ?= .context/last-release
KIND ?= NON_VERSIONED
RELEASE ?= newest
# Exported and read by name in the recipe below, never inserted into it: a password may
# hold a dollar sign, which the shell would expand.
SEED_DATABASE_URL ?=
export SEED_DATABASE_URL

seed-with-the-last-release:
	# An empty WORK would send the remove below at the root of the disk, and a KIND or
	# RELEASE the script refuses would remove a root before the script refuses it.
	@test -n "$(WORK)" && { test "$(KIND)" = NON_VERSIONED || test "$(KIND)" = GIT || test "$(KIND)" = POSTGRESQL; }
	@test "$(RELEASE)" = newest || test "$(RELEASE)" = full
	rm -rf "$(WORK)/$(if $(filter full,$(RELEASE)),full/,)$(KIND)"
	rm -f "$(WORK)"/*/release
	@scripts/seed-with-the-last-release.sh --work "$(WORK)" --kind "$(KIND)" \
		--release "$(RELEASE)" \
		$(if $(SEED_DATABASE_URL),--database-url "$$SEED_DATABASE_URL",)
