.PHONY: install dev build preview lint lint-fix typecheck test test-watch coverage api routes check

# `api` runs here too: src/api/generated/ is gitignored, so typecheck and test
# have nothing to resolve against in a fresh clone until it has been generated.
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

check: lint typecheck test
