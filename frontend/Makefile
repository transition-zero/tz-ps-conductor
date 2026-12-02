.PHONY: install dev build mcp-view preview lint lint-fix typecheck extract test test-watch routes check mocks-check e2e a11y-audit

install:
	pnpm install
	rm -rf node_modules/.vite

dev:
	pnpm dev

build:
	pnpm build

# PROTOTYPE: the MCP Apps view of show_chart, as the one file dist-mcp-view/mcp-chart.html,
# which the backend config key mcp.chart_view_file names.
mcp-view:
	pnpm exec vite build --config vite.mcp-view.config.ts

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
check: lint typecheck test build mocks-check

# The SDK ships its MSW handlers and faker factories beside its hooks, and only tests
# may import them. Reads the last build, so run `build` first.
mocks-check:
	@! grep -rlE '\[MSW\]|@faker-js|mswjs' dist || { echo "The build holds msw or faker code." >&2; exit 1; }

e2e: build
	pnpm exec playwright install chromium
	pnpm exec playwright test

# Audits the app already running at A11Y_BASE_URL (default http://localhost:3000), such
# as the backend serving `make bundle`.
a11y-audit:
	pnpm exec playwright install chromium
	pnpm a11y-audit
