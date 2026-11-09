.PHONY: install api refresh drift lock-check lint lint-fix typecheck test check

install:
	pnpm install

# Regenerate the typed client, Query hooks and MSW handlers from contracts/openapi,
# then refresh both apps' copies. Rerun after any change to the contract.
api:
	pnpm generate-api
	$(MAKE) refresh

# Each app holds a copy of this package that only its own `pnpm install` updates, and
# Vite keeps its pre-bundle of it in node_modules/.vite until that is removed. A
# running dev server still needs a restart.
refresh:
	cd ../frontend && pnpm install && rm -rf node_modules/.vite
	cd ../frontend-next && pnpm install && rm -rf node_modules/.vite

# git diff cannot see a file Orval has only just created, so the untracked scan
# catches a new contract path that was generated but never committed.
drift:
	pnpm generate-api
	git diff --exit-code -- src/generated
	@untracked=$$(git ls-files --others --exclude-standard -- src/generated); \
	if [ -n "$$untracked" ]; then \
		echo "Generated but not committed:" >&2; \
		echo "$$untracked" >&2; \
		exit 1; \
	fi

# pnpm leaves the peer ranges it recorded for this `file:` package alone when
# package.json changes, and a frozen install does not notice.
lock-check:
	node scripts/check-peer-locks.mjs

lint:
	pnpm exec biome check

lint-fix:
	pnpm exec biome check --write

typecheck:
	pnpm exec tsc --noEmit

test:
	pnpm test

check: drift lock-check lint typecheck test
