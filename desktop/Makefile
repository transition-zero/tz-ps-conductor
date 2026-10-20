.PHONY: install build start lint lint-fix typecheck test smoke check

install:
	pnpm install

build:
	pnpm build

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
# backend's venv and the frontend bundled into it (the root `make bundle`).
smoke: build
	pnpm exec playwright test --project app

check: lint typecheck test build
