.PHONY: install lint lint-imports test test-bdd test-bdd-postgresql coverage pypsa-coverage maintainability mutation-check member-lists member-lists-check registry registry-check registry-narrowing-check calliope-registry calliope-registry-check calliope-registry-narrowing-check models models-check grammar grammar-check release-manifest release-manifest-check release release-metadata-check release-sbom release-smoke serve template-references template-references-check

# The pre-commit config lives at the repo root (one git hook per repo), so
# point pre-commit at it explicitly since we run from backend/.
PRE_COMMIT_CONFIG = ../.pre-commit-config.yaml

install:
	uv sync --all-packages --all-extras
	uv run pre-commit install --config $(PRE_COMMIT_CONFIG)

# The Biome hooks are skipped: they shell out to `pnpm exec biome`,
# and this target has to work on a setup that installed the backend alone. The root
# `make lint` runs each through its subproject's own target.
lint:
	SKIP=frontend-sdk-biome,frontend-biome,desktop-biome uv run pre-commit run --all-files --show-diff-on-failure --config $(PRE_COMMIT_CONFIG)

# Check the package-boundary contracts on their own (also run inside `make lint`
# via the backend-import-linter pre-commit hook). Config: [tool.importlinter].
lint-imports:
	uv run lint-imports

# Install and start the HTTP API outside Docker.
serve:
	scripts/serve.sh

test:
	uv run pytest -n auto

# The acceptance scenarios alone, printed as Given/When/Then. `make test` already
# runs them, but only prints the generated test ids. Note the reporter marks a
# whole scenario FAILED without pointing at the step that broke; read the
# traceback for that. Serial, not -n auto: interleaved worker output would make
# the Given/When/Then report unreadable.
test-bdd:
	uv run pytest tests/test_features.py tests/acceptance -vv --gherkin-terminal-reporter

# The acceptance scenarios on PostgreSQL, as the `bdd-postgresql` CI job runs them.
test-bdd-postgresql:
	uv run pytest tests/test_features.py tests/acceptance --versioned-warehouse=postgresql -n auto

coverage:
	uv run pytest --cov -n auto

# The PyPSA coverage notebooks, which CI leaves out. Run on demand; update
# docs/examples/pypsa/COVERAGE.md only when a gap closes or changes. Its "Run the
# assessment" says how.
pypsa-coverage:
	uv run pytest tests/test_examples_notebooks.py --pypsa-coverage -n auto

maintainability:
	uv run python ci_scripts/maintainability_report.py

# Lists every test that fails only under mutmut. PACKAGE=<name> checks one package.
mutation-check:
	uv run python -m ci_scripts.mutation_kit --settings mutation.toml check $(if $(PACKAGE),--package $(PACKAGE))

registry:
	uv run python ci_scripts/generate_registry.py

registry-check:
	uv run python ci_scripts/generate_registry.py --check

# Refuse a registry bump that makes an attribute accept less than it did. Reads
# the previous artefact out of git, so CI needs the base ref fetched.
# NARROWING_ARGS lets CI add --require-baseline without a second copy of the
# command: a local run should say it has nothing to compare and stop being
# useful, and CI should fail instead.
NARROWING_ARGS ?=
registry-narrowing-check:
	uv run python ci_scripts/check_registry_narrowing.py $(NARROWING_ARGS)

calliope-registry:
	uv run python ci_scripts/generate_calliope_registry.py

calliope-registry-check:
	uv run python ci_scripts/generate_calliope_registry.py --check

# The Calliope counterpart of registry-narrowing-check, taking the same NARROWING_ARGS.
calliope-registry-narrowing-check:
	uv run python ci_scripts/check_calliope_registry_narrowing.py $(NARROWING_ARGS)

models:
	uv run python ci_scripts/generate_pydantic_models.py

models-check:
	uv run python ci_scripts/generate_pydantic_models.py --check

# The tool that generates the expression parser. Only `make grammar` and `make
# grammar-check` need it, and Java to run it. curl, not Python, fetches it: a Python
# from python.org has no CA certificates until its installer's script is run.
ANTLR_VERSION = 4.13.2
ANTLR_JAR = build/antlr/antlr-$(ANTLR_VERSION)-complete.jar
ANTLR_JAR_URL = https://repo1.maven.org/maven2/org/antlr/antlr4/$(ANTLR_VERSION)/antlr4-$(ANTLR_VERSION)-complete.jar
ANTLR_JAR_SHA256 = eae2dfa119a64327444672aff63e9ec35a20180dc5b8090b7a6ab85125df4d76
CHECK_ANTLR_JAR = echo "$(ANTLR_JAR_SHA256)  $(1)" | shasum -a 256 -c -

$(ANTLR_JAR):
	mkdir -p $(dir $@)
	curl -fsSL --retry 5 --retry-delay 10 -o $@.download $(ANTLR_JAR_URL)
	$(call CHECK_ANTLR_JAR,$@.download)
	mv $@.download $@

# A jar already on disk, as CI restores from its cache, skips the recipe above, so each
# use checks it again.
grammar: $(ANTLR_JAR)
	$(call CHECK_ANTLR_JAR,$(ANTLR_JAR))
	uv run --no-project python ci_scripts/generate_grammar.py --jar $(ANTLR_JAR)

grammar-check: $(ANTLR_JAR)
	$(call CHECK_ANTLR_JAR,$(ANTLR_JAR))
	uv run --no-project python ci_scripts/generate_grammar.py --jar $(ANTLR_JAR) --check

# Prints the PyPSA reference values of every acceptance template, computed with PyPSA alone.
template-references:
	uv run python -m ci_scripts.compute_template_references

# Fails when a value a template records differs from PyPSA's. CI runs the same comparison
# in tests/test_compute_template_references.py; this target prints each difference.
template-references-check:
	uv run python -m ci_scripts.compute_template_references --check

# Run after adding or removing a package under libs/.
member-lists:
	uv run --no-project python ci_scripts/generate_member_lists.py

member-lists-check:
	uv run --no-project python ci_scripts/generate_member_lists.py --check

release-manifest:
	uv run python ci_scripts/generate_release_manifest.py

release-manifest-check:
	uv run python ci_scripts/generate_release_manifest.py --check

# Builds the wheel and sdist into build/release/dist from the committed manifest, so run
# `make release-manifest-check` first. The frontend ships only if `make bundle` ran.
release:
	$(if $(VERSION),,$(error VERSION is required, e.g. make release VERSION=0.1.0))
	uv run python ci_scripts/generate_release_manifest.py --validate-version '$(VERSION)'
	rm -rf build/release
	uv run python ci_scripts/generate_release_manifest.py --stage build/release --version '$(VERSION)'
	uv build build/release

# Checks that the metadata of the wheel and sdist `make release` built is what PyPI
# accepts. twine does not render a Markdown README.
release-metadata-check:
	uv run twine check --strict build/release/dist/*

# Writes the wheel's CycloneDX SBOM to build/release/sbom/, from uv.lock and the frontend's
# lock. Not into dist/: PyPI takes every file there, and twine refuses a .cdx.json.
release-sbom:
	$(if $(VERSION),,$(error VERSION is required, e.g. make release-sbom VERSION=0.1.0))
	$(if $(filter 1,$(words $(wildcard build/release/dist/*.whl))),,$(error expected one wheel in build/release/dist; run `make release` first))
	mkdir -p build/release/sbom
	uv run python ci_scripts/sbom.py wheel --version '$(VERSION)' --output 'build/release/sbom/$(notdir $(wildcard build/release/dist/*.whl)).cdx.json'

release-smoke:
	uv run python ci_scripts/smoke_test_wheel.py build/release/dist
