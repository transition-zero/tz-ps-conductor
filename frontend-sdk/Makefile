.PHONY: install api grammar refresh drift lock-check lint lint-fix typecheck test check

install:
	pnpm install

# Regenerate the typed client, Query hooks and MSW handlers from contracts/openapi,
# then refresh both apps' copies. Rerun after any change to the contract.
api:
	pnpm generate-api
	$(MAKE) refresh

# Regenerate the expression parser in src/expressions/generated from contracts/grammar,
# then refresh both apps' copies. Rerun after any change to the grammar or its messages.
grammar:
	pnpm generate-grammar
	$(MAKE) refresh

# Each app holds a copy of this package that only its own pnpm updates, and Vite keeps
# its pre-bundle of it in node_modules/.vite until that is removed. `pnpm install`
# keeps the dependencies it recorded for a `file:` package, so a new one needs
# `update`. A running dev server still needs a restart.
refresh:
	cd ../frontend && pnpm update @tz-ps-conductor/sdk && rm -rf node_modules/.vite
	cd ../frontend-next && pnpm update @tz-ps-conductor/sdk && rm -rf node_modules/.vite

# Regenerates the client and the parser over the committed trees and compares each, so
# a new, changed or removed file fails whether or not it is staged. The committed trees
# are put back afterwards, by a trap armed only once both copies exist: armed earlier, a
# failed copy would delete the committed trees.
drift:
	@set -e; tmp=$$(mktemp -d); \
	trap 'rm -rf "$$tmp"' EXIT; \
	cp -R src/generated "$$tmp/api"; \
	cp -R src/expressions/generated "$$tmp/grammar"; \
	trap 'rm -rf src/generated src/expressions/generated; cp -R "$$tmp/api" src/generated; cp -R "$$tmp/grammar" src/expressions/generated; rm -rf "$$tmp"' EXIT; \
	pnpm generate-api; \
	pnpm generate-grammar; \
	rc=0; diff -r "$$tmp/api" src/generated || rc=1; \
	diff -r "$$tmp/grammar" src/expressions/generated || rc=1; exit $$rc

# pnpm leaves the peer ranges and dependencies it recorded for this `file:` package
# alone when package.json changes, and a frozen install does not notice.
lock-check:
	node scripts/check-locks.mjs

lint:
	pnpm exec biome check

lint-fix:
	pnpm exec biome check --write

typecheck:
	pnpm exec tsc --noEmit

test:
	pnpm test

check: drift lock-check lint typecheck test
