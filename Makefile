.PHONY: install dev try-workflows lint test check bundle e2e docker-postgresql docker-postgresql-stop

STATIC_DIR := backend/libs/tz_ps_app/src/tz_ps_app/static

# Set the whole repo up. The backend half also installs the shared git hook, so
# run this rather than either subproject's install on a fresh clone.
install:
	$(MAKE) -C backend install
	$(MAKE) -C frontend-sdk install
	$(MAKE) -C frontend install
	$(MAKE) -C frontend-next install
	$(MAKE) -C desktop install

# The dev servers: backend on :8080, frontend on :3000 and frontend-next on :5173.
# The backend also serves /api/mcp when the config's mcp.enabled is true.
# Each frontend proxies the API's paths to the backend, so use :3000 or :5173;
# :8080 serves no app. `kill 0` takes down the whole process group, so Ctrl-C stops
# all three.
dev:
	@trap 'kill 0' INT TERM; \
	$(MAKE) -C backend serve & \
	$(MAKE) -C frontend dev & \
	$(MAKE) -C frontend-next dev & \
	wait

# The workflow editor against a real server, from this checkout: the backend as
# `make -C backend serve` starts it (its sync drops the dev group, as `make dev` does),
# storing under .context/; a fresh short-of-supply network and the raise-gas and top-up-gas workflows
# that reads it; and frontend-next pointed at it. Each takes the first free port from
# :8080 and :5173. Ctrl-C stops both.
try-workflows:
	@free() { port=$$1; while lsof -ti tcp:$$port -sTCP:LISTEN >/dev/null; do port=$$((port + 1)); done; echo $$port; }; \
	api=$$(free 8080); web=$$(free 5173); network=short-$$(date +%m%d-%H%M%S); \
	trap 'kill 0' INT TERM; \
	TZ_PS_CONDUCTOR_CONFIG="{\"storage\": {\"root_path\": \"$(CURDIR)/.context/tz_ps_composer\"}, \"http_server\": {\"port\": $$api}}" \
		$(MAKE) -C backend serve & \
	until curl -sf -o /dev/null http://127.0.0.1:$$api/api/capabilities; do sleep 1; done; \
	API=http://127.0.0.1:$$api/api NETWORK=$$network $(MAKE) -C frontend-next seed-demo ARGS=--with-workflow || kill 0; \
	VITE_API_PROXY_TARGET=http://127.0.0.1:$$api $(MAKE) -C frontend-next dev PORT=$$web & \
	echo; echo "Open http://localhost:$$web/projects/Demo/workflows/raise-gas"; echo; \
	wait

# Every pre-commit hook, both sides included.
lint:
	$(MAKE) -C backend lint
	$(MAKE) -C frontend-sdk lint
	$(MAKE) -C frontend lint
	$(MAKE) -C frontend-next lint
	$(MAKE) -C desktop lint

test:
	$(MAKE) -C backend test
	$(MAKE) -C frontend-sdk test
	$(MAKE) -C frontend test
	$(MAKE) -C frontend-next test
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
	$(MAKE) -C frontend-next typecheck
	$(MAKE) -C frontend-next build
	$(MAKE) -C desktop typecheck
	$(MAKE) -C desktop build

# The built frontend, copied into tz_ps_app so it serves the app and the API from one
# origin.
bundle:
	$(MAKE) -C frontend build
	rm -rf $(STATIC_DIR)
	mkdir -p $(STATIC_DIR)
	cp -R frontend/dist/. $(STATIC_DIR)/

# Not part of `check`: it needs a browser and starts a backend per worker.
e2e: bundle
	$(MAKE) -C frontend e2e

# The PostgreSQL image on :8080, against a PostgreSQL container that keeps its files in
# POSTGRES_DATA (default .context/postgres). The stop target keeps that folder.
docker-postgresql:
	scripts/docker-postgresql.sh start

docker-postgresql-stop:
	scripts/docker-postgresql.sh stop
