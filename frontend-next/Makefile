.PHONY: install dev build preview lint lint-fix typecheck extract test test-watch routes check e2e a11y-audit

install:
	pnpm install
	rm -rf node_modules/.vite

dev:
	pnpm dev

build:
	pnpm build

preview:
	pnpm preview

lint:
	pnpm exec biome check
	pnpm exec lingui check sync --clean

lint-fix:
	pnpm exec biome check --write

extract:
	pnpm exec lingui extract --clean

typecheck:
	pnpm exec tsc --noEmit

test:
	pnpm test

test-watch:
	pnpm test:watch

# `vite dev` and `vite build` regenerate the route tree themselves; this is for
# when neither has run.
routes:
	pnpm generate-routes

# `build` earns its place here: an import that resolves for tsc and vitest but not
# for the bundler, a moved stylesheet say, fails nothing else.
check: lint typecheck test build

e2e: build
	pnpm exec playwright install chromium
	pnpm exec playwright test

# Audits the app already running at A11Y_BASE_URL (default http://localhost:3000), such
# as the backend serving `make bundle FRONTEND=frontend-next`.
a11y-audit:
	pnpm exec playwright install chromium
	pnpm a11y-audit
