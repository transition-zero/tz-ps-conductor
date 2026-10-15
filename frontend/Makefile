.PHONY: install dev build preview lint lint-fix typecheck boundaries test test-watch coverage api routes check a11y-audit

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

# The boundary check lives here rather than in a hook of its own: the root
# `make lint` is what the required `lint.yml` job runs, so this is the one target
# a check has to be in to gate every PR.
lint:
	pnpm exec biome check
	pnpm check:boundaries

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
check: lint typecheck test build

# Needs the app and API running; CLAUDE.md's Commands section says how it runs.
a11y-audit:
	pnpm exec puppeteer browsers install chrome
	pnpm a11y-audit
