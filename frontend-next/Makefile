.PHONY: install dev build preview lint lint-fix typecheck test test-watch api routes check

# `api` runs here too, so a contract that moved under you is picked up on install.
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

# Regenerate the TypeScript SDK in src/sdk/generated from the OpenAPI contract in
# contracts/openapi. The frontend-next-api hook runs it on a commit that touches the
# contract.
api:
	pnpm generate-api

# `vite dev` and `vite build` regenerate the route tree themselves; this is for
# when neither has run.
routes:
	pnpm generate-routes

# `build` earns its place here: an import that resolves for tsc and vitest but not
# for the bundler, a moved stylesheet say, fails nothing else.
check: lint typecheck test build
