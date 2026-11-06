.PHONY: install dev build preview lint lint-fix typecheck catalogue extract test test-watch routes check

install:
	pnpm install

dev:
	pnpm dev

build:
	pnpm build

preview:
	pnpm preview

lint:
	pnpm exec biome check
	$(MAKE) catalogue

lint-fix:
	pnpm exec biome check --write

# Extracts, so a stale catalogue is left up to date to commit, and fails if that
# changed it.
catalogue:
	@before=$$(mktemp); \
	cp src/locales/en-GB/messages.po "$$before"; \
	pnpm exec lingui extract > /dev/null; \
	if ! cmp -s "$$before" src/locales/en-GB/messages.po; then \
		rm "$$before"; \
		echo "src/locales/en-GB/messages.po was stale; extracted it. Commit the change."; \
		exit 1; \
	fi; \
	rm "$$before"

extract:
	pnpm extract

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
