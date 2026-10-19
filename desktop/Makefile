.PHONY: install build package start lint lint-fix typecheck test smoke check

install:
	pnpm install

build:
	pnpm build

# The unsigned installer for this machine's OS, in release/. electron-builder cannot
# cross-build these, so each OS builds its own.
package:
	pnpm package

# Runs the app against the tz-ps-composer that TZ_PS_COMPOSER_DESKTOP_BACKEND names,
# or the one on PATH.
start:
	pnpm start

lint:
	pnpm exec biome check

lint-fix:
	pnpm exec biome check --write

typecheck:
	pnpm exec tsc --noEmit

test:
	pnpm exec playwright test --project supervisor

# Not part of `check`: it starts the app against a real backend, which needs the
# backend's venv and the frontend bundled into it (the root `make bundle`). Set
# DESKTOP_APP_EXECUTABLE to the packaged app's executable to test that instead.
smoke: build
	pnpm exec playwright test --project app

check: lint typecheck test build
