.PHONY: install dev build preview storybook storybook-build lint lint-fix typecheck boundaries test test-watch coverage api grammar routes check e2e e2e-visual e2e-update-snapshots a11y-audit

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

# Runs the jsdom unit project and the Storybook projects, whose stories run in
# Playwright's Chromium, light and dark. The browser install is a no-op once cached.
test:
	pnpm exec playwright install chromium
	pnpm test

test-watch:
	pnpm test:watch

coverage:
	pnpm test:coverage

storybook:
	pnpm exec storybook dev --port 6006

# Builds into storybook-static/, never dist/, so the app's build is unchanged by it.
storybook-build:
	pnpm exec storybook build

# Regenerate the typed client, Query hooks and MSW handlers from
# contracts/openapi. Rerun after any change to the contract.
api:
	pnpm generate-api

# Regenerate the expression parser in src/lib/expressions/generated from
# contracts/grammar. Rerun after any change to the grammar or its messages.
grammar:
	pnpm generate-grammar

# `vite dev` and `vite build` regenerate the route tree themselves; this is for
# when neither has run.
routes:
	pnpm generate-routes

# `build` earns its place here: an import that resolves for tsc and vitest but not
# for the bundler — a moved stylesheet, say — fails nothing else.
check: lint typecheck test build

# The end-to-end suite runs against the build `make bundle` copied into the backend,
# so build and bundle first, or run the root `make e2e`. Visual assertions are skipped
# unless E2E_VISUAL is set: the baselines are renders from the image below. The browser
# install is a no-op once Playwright's Chromium is cached.
e2e:
	pnpm exec playwright install chromium
	pnpm exec playwright test

# Bump the tag and the digest with @playwright/test: the image's browser has to be
# the one that package drives.
PLAYWRIGHT_IMAGE := mcr.microsoft.com/playwright:v1.64.0-noble@sha256:06a9939e57531807f8d5fd76ce44b53165ffb7d7501d87ab10e285c20b1e971f
PLAYWRIGHT_SERVER_PORT ?= 3123
PLAYWRIGHT_PLATFORM ?= linux/amd64

# The browser runs in the image, as linux/amd64 to match CI's renders; the servers and
# the test runner stay on this machine, and the browser reaches them over the
# websocket. Emulated, the first run is slow.
define run_in_image
	@docker info >/dev/null 2>&1 || { echo "Docker is not running. Start Docker, then run make $@ again." >&2; exit 1; }
	@container=$$(docker run -d --rm --platform $(PLAYWRIGHT_PLATFORM) \
		-p 127.0.0.1:$(PLAYWRIGHT_SERVER_PORT):3000 -v "$(CURDIR):/work:ro" -w /work \
		$(PLAYWRIGHT_IMAGE) node node_modules/@playwright/test/cli.js run-server --port 3000 --host 0.0.0.0) || exit 1; \
	trap 'docker stop $$container >/dev/null' EXIT; \
	tries=0; until curl -so /dev/null http://127.0.0.1:$(PLAYWRIGHT_SERVER_PORT)/; do \
		tries=$$((tries + 1)); [ $$tries -lt 120 ] || { echo "The Playwright server did not start." >&2; exit 1; }; \
		sleep 1; \
	done; \
	E2E_VISUAL=1 E2E_BROWSER_WS_ENDPOINT=ws://127.0.0.1:$(PLAYWRIGHT_SERVER_PORT)/ pnpm exec playwright test --grep @visual $(1)
endef

e2e-visual:
	$(call run_in_image)

e2e-update-snapshots:
	$(call run_in_image,--update-snapshots)

# Audits the app already running at A11Y_BASE_URL (default http://localhost:3000), so
# start the root `make dev` first.
a11y-audit:
	pnpm exec playwright install chromium
	pnpm a11y-audit
