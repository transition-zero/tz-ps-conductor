# Lazily expanded (`=`, not `:=`): this shells out to read pyproject.toml, and
# with `:=` it would run on every make invocation, including from a directory
# where pyproject.toml is absent - where it expands to empty and the recipe
# silently becomes `--with tz-osemosys==`.
OSEMOSYS_PIN = $(shell python3 -c "import tomllib,pathlib;print(tomllib.loads(pathlib.Path('pyproject.toml').read_text())['tool']['tz-ps']['codegen-pins']['tz-osemosys'])")

.PHONY: install lint lint-imports test test-bdd coverage maintainability registry registry-check osemosys-registry osemosys-registry-check openapi openapi-check models models-check serve convert-warehouse republish-results give-up-on-run

# The pre-commit config lives at the repo root (one git hook per repo), so
# point pre-commit at it explicitly since we run from backend/.
PRE_COMMIT_CONFIG = ../.pre-commit-config.yaml

install:
	uv sync --all-packages --all-extras
	uv run pre-commit install --config $(PRE_COMMIT_CONFIG)

lint:
	uv run pre-commit run --all-files --show-diff-on-failure --config $(PRE_COMMIT_CONFIG)

# Check the package-boundary contracts on their own (also run inside `make lint`
# via the backend-import-linter pre-commit hook). Config: [tool.importlinter].
lint-imports:
	uv run lint-imports

# Install and start the HTTP API outside Docker.
serve:
	scripts/serve.sh

convert-warehouse:
	scripts/convert-warehouse.sh

republish-results:
	scripts/republish-results.sh

# Takes a run id: make give-up-on-run RUN=<run-id>
give-up-on-run:
	scripts/give-up-on-run.sh $(RUN)

test:
	uv run pytest

# The acceptance scenarios alone, printed as Given/When/Then. `make test` already
# runs them, but only prints the generated test ids. Note the reporter marks a
# whole scenario FAILED without pointing at the step that broke; read the
# traceback for that.
test-bdd:
	uv run pytest tests/test_features.py -vv --gherkin-terminal-reporter

coverage:
	uv run pytest --cov

maintainability:
	uv run python ci_scripts/maintainability_report.py

registry:
	uv run python ci_scripts/generate_registry.py

registry-check:
	uv run python ci_scripts/generate_registry.py --check

# tz-osemosys pins a solver stack that conflicts with this workspace's, so the
# generator runs in an ephemeral environment holding nothing of ours.
osemosys-registry:
	uv run --isolated --with tz-osemosys==$(OSEMOSYS_PIN) --no-project \
		python ci_scripts/generate_osemosys_registry.py

osemosys-registry-check:
	uv run --isolated --with tz-osemosys==$(OSEMOSYS_PIN) --no-project \
		python ci_scripts/generate_osemosys_registry.py --check

openapi:
	uv run --group codegen python ci_scripts/generate_openapi_components.py

openapi-check:
	uv run --group codegen python ci_scripts/generate_openapi_components.py --check

models:
	uv run python ci_scripts/generate_pydantic_models.py

models-check:
	uv run python ci_scripts/generate_pydantic_models.py --check
