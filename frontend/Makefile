.PHONY: install dev build preview lint lint-fix typecheck boundaries test test-watch coverage api routes check

# `api` runs here too, so a contract that moved under you is picked up on install.
# Installing the git hook needs the backend's toolchain — see `make -C backend install`.
install:
	pnpm install
	$(MAKE) api

dev:
	pnpm dev

build:
	pnpm build

preview:
	pnpm preview

lint:
	pnpm exec biome check

lint-fix:
	pnpm exec biome check --write

boundaries:
	pnpm check:boundaries

typecheck:
	pnpm exec tsc --noEmit

test:
	pnpm test

test-watch:
	pnpm test:watch

coverage:
	pnpm test:coverage

# Regenerate the typed client, Query hooks and MSW handlers from
# contracts/openapi. Rerun after any change to the contract.
api:
	pnpm generate-api

# `vite dev` and `vite build` regenerate the route tree themselves; this is for
# when neither has run.
routes:
	pnpm generate-routes

# `build` earns its place here: an import that resolves for tsc and vitest but not
# for the bundler — a moved stylesheet, say — fails nothing else.
check: lint typecheck boundaries test build
