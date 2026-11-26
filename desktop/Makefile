.PHONY: install build payload package start lint lint-fix typecheck test smoke check

install:
	pnpm install

build:
	pnpm build

# The standalone Python with Conductor installed, without Calliope, in payload/, for this
# machine's OS and architecture. Needs uv, and the frontend bundled into the backend by
# the root `make bundle FRONTEND=frontend-next`. VERSION stamps the wheel.
VERSION ?= 0.0.0+dev
payload:
	node scripts/payload.ts --version '$(VERSION)'

# The unsigned installer for this machine's OS, in release/, carrying the payload.
# electron-builder cannot cross-build these, so each OS builds its own.
package: payload
	pnpm package

# Runs the app against the tz-ps-conductor that TZ_PS_CONDUCTOR_DESKTOP_BACKEND names,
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
	pnpm exec playwright test --project node

# Not part of `check`: it starts the app against a real backend, which needs the
# backend's venv and frontend-next bundled into it (the root `make bundle
# FRONTEND=frontend-next`). Set DESKTOP_APP_EXECUTABLE to the packaged app's executable
# to test that instead.
smoke: build
	pnpm exec playwright test --project app

check: lint typecheck test build
