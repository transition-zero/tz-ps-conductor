.PHONY: install dev demo seed-demo node-version build preview lint lint-fix typecheck extract test test-watch routes check mocks-check e2e a11y-audit

install:
	pnpm install
	rm -rf node_modules/.vite

# Vite loads a Lingui native binding that pnpm installs only under Node 24 (engines in
# package.json); under an older Node, Vite says only "Cannot find native binding".
node-version:
	@node -e 'process.exit(Number(process.versions.node.split(".")[0]) < 24 ? 1 : 0)' || \
		(echo "Node 24 or newer is needed, not $$(node -v): nvm use 24, then make install." && exit 1)

# PORT picks another port than :5173.
dev: node-version
	pnpm dev $(if $(PORT),--port $(PORT) --strictPort)

# The app with a mock server in the browser, for the workflow editor with no backend.
demo: node-version
	pnpm dev:demo

# Seeds a running server (API=http://127.0.0.1:8080/api) with the raise-gas example's
# project and network; ARGS=--with-workflow stores its workflows too.
seed-demo: node-version
	node scripts/seed-demo.ts $(ARGS)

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
