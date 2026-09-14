.PHONY: install dev lint typecheck test build check

# Set the whole repo up. The backend half also installs the shared git hook, so
# run this rather than either subproject's install on a fresh clone.
install:
	$(MAKE) -C backend install
	$(MAKE) -C frontend install

# Both dev servers, backend on :8080 and frontend on :3000. The frontend proxies
# the API's paths to the backend, so use :3000 — :8080 serves no app.
# `kill 0` takes down the whole process group, so Ctrl-C stops both.
dev:
	@trap 'kill 0' INT TERM; \
	$(MAKE) -C backend serve & \
	$(MAKE) -C frontend dev & \
	wait

# Every pre-commit hook, both sides included.
lint:
	$(MAKE) -C backend lint

# Only the frontend has a separate typecheck step; the backend's mypy runs as a
# pre-commit hook, so `lint` already covers it.
typecheck:
	$(MAKE) -C frontend typecheck

test:
	$(MAKE) -C backend test
	$(MAKE) -C frontend test

# Only the frontend has a build step, and it is a gate rather than a by-product:
# an import can resolve for tsc and vitest and still fail the bundler.
build:
	$(MAKE) -C frontend build

check: lint typecheck test build
