# Composer Warehouse Config API Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give `tz_ps_composer` a config-driven warehouse: a `TZ_PS_COMPOSER_CONFIG`-controlled `ComposerWarehouse` singleton, a `Project` class for create/get/list/load, and a `Network.save()` that persists through it.

**Architecture:** Three files in `backend/src/tz_ps_composer/`: `warehouse.py` (env-var/config resolution + the `ComposerWarehouse` singleton wrapping the existing `JsonProjectWarehouse`/`JsonNetworkWarehouse` adapters), `project.py` (the new `Project` class), and `network.py` (extended with a `project` property and a `save()` method). Full design rationale: `docs/superpowers/specs/2026-07-29-composer-warehouse-config-design.md`.

**Tech Stack:** Python 3.11+, pydantic v2, pytest. No new dependency - `tz-ps-datawarehouse` is already a dependency of the `backend` root project.

## Global Constraints

- Package boundaries: `tz_ps_composer` may depend on `tz_ps_datawarehouse` and `tz_ps_models` (already does); this work adds no new cross-package imports beyond that.
- Typing: mypy `strict = true` - every new/changed file must type-check clean.
- Linting: ruff (`E, F, I, UP, B, SIM`, line length 100, target py311); format with `ruff format`.
- Tests: pytest, `--import-mode=importlib`; new tests live in `backend/tests/` (the root app's own test directory - `tz_ps_composer` is not a workspace lib with its own `tests/`).
- No new runtime dependency or packaging change without confirming with the user first (none is needed here).
- A task is only "done" once `make coverage`, `make lint`, and `make lint-imports` all pass clean (all run from `backend/`).
- Config is resolved **lazily** - `import tz_ps_composer` must never fail because of `TZ_PS_COMPOSER_CONFIG`.
- Every test that touches the warehouse must set `TZ_PS_COMPOSER_CONFIG` to a `tmp_path`-rooted config via `monkeypatch.setenv` - never touch the real `~/tz_ps_composer`.
- Tests in this plan use `framework="acme-fw"` (a name nothing registers) rather than `tz_ps_pypsa.FRAMEWORK_NAME`/`"pypsa"`, because `backend/tests/test_network.py` already imports `tz_ps_pypsa` at module scope, which registers a real `PyPSAFramework` for `"pypsa"` as a permanent, process-wide, import-time side effect for the rest of the pytest session. Using a distinct, never-registered framework name sidesteps that entirely (component round-tripping through JSON always uses the generic `ComponentModelFramework` fallback), which is simpler than a registry-clearing fixture and doesn't risk interfering with `test_network.py`'s own pypsa-dependent tests.

---

### Task 1: Warehouse config resolution

**Files:**
- Create: `backend/src/tz_ps_composer/warehouse.py`
- Test: `backend/tests/test_warehouse_config.py` (new)

**Interfaces:**
- Consumes: nothing from other tasks.
- Produces (used by Task 2 and Task 4):
  - `InvalidWarehouseConfigError(ValueError)` - raised for any config resolution failure.
  - `_resolve_root() -> Path` - module-private; resolves `TZ_PS_COMPOSER_CONFIG` (or the default) to a root directory. Not part of the public API but imported directly by tests.
  - `_ENV_VAR = "TZ_PS_COMPOSER_CONFIG"` module constant (tests may reference the literal string directly instead of importing this - either is fine).

- [ ] **Step 1: Write the failing tests**

Create `backend/tests/test_warehouse_config.py`:

```python
"""Tests for TZ_PS_COMPOSER_CONFIG resolution."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from tz_ps_composer.warehouse import InvalidWarehouseConfigError, _resolve_root

_ENV_VAR = "TZ_PS_COMPOSER_CONFIG"


class TestResolveRoot:
    def test_defaults_to_a_home_directory_subfolder(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.delenv(_ENV_VAR, raising=False)
        assert _resolve_root() == Path.home() / "tz_ps_composer"

    def test_reads_a_json_object_directly(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        monkeypatch.setenv(
            _ENV_VAR, json.dumps({"warehouse": "JSON", "root_path": str(tmp_path / "data")})
        )
        assert _resolve_root() == tmp_path / "data"

    def test_reads_a_path_to_a_json_file(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        config_file = tmp_path / "config.json"
        config_file.write_text(
            json.dumps({"warehouse": "JSON", "root_path": str(tmp_path / "data")})
        )
        monkeypatch.setenv(_ENV_VAR, str(config_file))
        assert _resolve_root() == tmp_path / "data"

    def test_expands_a_tilde_in_root_path(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setenv(
            _ENV_VAR, json.dumps({"warehouse": "JSON", "root_path": "~/tz_ps_composer_test"})
        )
        assert _resolve_root() == Path.home() / "tz_ps_composer_test"

    def test_rejects_a_value_that_is_neither_json_nor_a_readable_path(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setenv(_ENV_VAR, "not json and not a real path /nope")
        with pytest.raises(InvalidWarehouseConfigError):
            _resolve_root()

    def test_rejects_a_file_that_does_not_contain_valid_json(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        config_file = tmp_path / "config.json"
        config_file.write_text("not valid json")
        monkeypatch.setenv(_ENV_VAR, str(config_file))
        with pytest.raises(InvalidWarehouseConfigError):
            _resolve_root()

    def test_rejects_an_unknown_warehouse_type(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        monkeypatch.setenv(_ENV_VAR, json.dumps({"warehouse": "GIT", "root_path": str(tmp_path)}))
        with pytest.raises(InvalidWarehouseConfigError):
            _resolve_root()

    def test_rejects_a_missing_root_path(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setenv(_ENV_VAR, json.dumps({"warehouse": "JSON"}))
        with pytest.raises(InvalidWarehouseConfigError):
            _resolve_root()

    def test_rejects_an_unknown_extra_key(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        monkeypatch.setenv(
            _ENV_VAR,
            json.dumps({"warehouse": "JSON", "root_path": str(tmp_path), "extra": "nope"}),
        )
        with pytest.raises(InvalidWarehouseConfigError):
            _resolve_root()
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd backend && uv run pytest tests/test_warehouse_config.py -v`
Expected: FAIL / ERROR - `tz_ps_composer.warehouse` does not exist yet (`ModuleNotFoundError`).

- [ ] **Step 3: Write the implementation**

Create `backend/src/tz_ps_composer/warehouse.py`:

```python
"""Config-driven access to the tz_ps_datawarehouse JSON adapters.

TZ_PS_COMPOSER_CONFIG selects and configures the warehouse backend: unset,
data lives under ~/tz_ps_composer; set, its value is either a JSON object
directly or a path to a JSON file containing one. Only the JSON backend is
supported today - a future git-backed backend is an additive change to
_WarehouseConfig.warehouse's Literal, not a breaking one.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, ValidationError

_ENV_VAR = "TZ_PS_COMPOSER_CONFIG"


class InvalidWarehouseConfigError(ValueError):
    """Raised when TZ_PS_COMPOSER_CONFIG doesn't resolve to a valid config."""


class _WarehouseConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    warehouse: Literal["JSON"]
    root_path: str


def _parse_config(raw: str) -> _WarehouseConfig:
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        path = Path(raw)
        try:
            text = path.read_text(encoding="utf-8")
        except OSError as exc:
            raise InvalidWarehouseConfigError(
                f"{_ENV_VAR} is neither valid JSON nor a readable file path: {raw!r}"
            ) from exc
        try:
            data = json.loads(text)
        except json.JSONDecodeError as exc:
            raise InvalidWarehouseConfigError(
                f"{_ENV_VAR} points to {raw!r}, which does not contain valid JSON"
            ) from exc

    try:
        return _WarehouseConfig.model_validate(data)
    except ValidationError as exc:
        raise InvalidWarehouseConfigError(f"invalid {_ENV_VAR}: {exc}") from exc


def _resolve_root() -> Path:
    raw = os.environ.get(_ENV_VAR)
    if raw is None:
        return Path.home() / "tz_ps_composer"
    config = _parse_config(raw)
    return Path(config.root_path).expanduser()
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd backend && uv run pytest tests/test_warehouse_config.py -v`
Expected: PASS (all `TestResolveRoot` tests green).

- [ ] **Step 5: Lint and commit**

Run: `cd backend && make lint`
Expected: clean (fix any ruff/mypy findings before committing).

```bash
cd backend
git add src/tz_ps_composer/warehouse.py tests/test_warehouse_config.py
git commit -m "Add TZ_PS_COMPOSER_CONFIG resolution for the composer warehouse"
```

---

### Task 2: `ComposerWarehouse` singleton + top-level export

**Files:**
- Modify: `backend/src/tz_ps_composer/warehouse.py` (adds `ComposerWarehouse` + `warehouse` below `_resolve_root`)
- Modify: `backend/src/tz_ps_composer/__init__.py`
- Test: `backend/tests/test_warehouse_config.py` (extend)

**Interfaces:**
- Consumes: `_resolve_root() -> Path` (Task 1), `JsonNetworkWarehouse`/`JsonProjectWarehouse` (`tz_ps_datawarehouse`, already installed).
- Produces (used by Task 4): `warehouse: ComposerWarehouse` with `.networks -> JsonNetworkWarehouse` and `.projects -> JsonProjectWarehouse` properties (module-level singleton in `tz_ps_composer.warehouse`, also re-exported from `tz_ps_composer`).

- [ ] **Step 1: Write the failing tests**

Add `NetworkKey, NetworkModel, ProjectModel` to `test_warehouse_config.py`'s imports (a new `from tz_ps_models import NetworkKey, NetworkModel, ProjectModel` line, alongside the existing `from tz_ps_composer.warehouse import ...` line, which becomes `from tz_ps_composer.warehouse import InvalidWarehouseConfigError, _resolve_root, warehouse`), then append:

```python
class TestComposerWarehouse:
    def test_networks_is_rooted_at_the_resolved_path(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        monkeypatch.setenv(_ENV_VAR, json.dumps({"warehouse": "JSON", "root_path": str(tmp_path)}))
        assert warehouse.networks.list() == []

    def test_projects_is_rooted_at_the_resolved_path(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        monkeypatch.setenv(_ENV_VAR, json.dumps({"warehouse": "JSON", "root_path": str(tmp_path)}))
        assert warehouse.projects.list() == []

    def test_projects_and_networks_share_the_same_root(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        # A project created via warehouse.projects must be visible to
        # warehouse.networks, proving both properties resolve to the same
        # root rather than two independent ones.
        monkeypatch.setenv(_ENV_VAR, json.dumps({"warehouse": "JSON", "root_path": str(tmp_path)}))
        warehouse.projects.create(ProjectModel(name="acme"))
        warehouse.projects.add_network(
            NetworkModel(project="acme", name="baseline", framework_name="acme-fw"),
            title="v1",
        )
        assert warehouse.networks.exists(NetworkKey(project="acme", name="baseline"))

    def test_reflects_env_var_changes_immediately(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        first_root = tmp_path / "first"
        second_root = tmp_path / "second"
        monkeypatch.setenv(
            _ENV_VAR, json.dumps({"warehouse": "JSON", "root_path": str(first_root)})
        )
        warehouse.projects.create(ProjectModel(name="acme"))
        monkeypatch.setenv(
            _ENV_VAR, json.dumps({"warehouse": "JSON", "root_path": str(second_root)})
        )
        assert warehouse.projects.list() == []
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd backend && uv run pytest tests/test_warehouse_config.py -v`
Expected: FAIL - `ImportError: cannot import name 'warehouse' from 'tz_ps_composer.warehouse'`.

- [ ] **Step 3: Write the implementation**

In `backend/src/tz_ps_composer/warehouse.py`, add `from tz_ps_datawarehouse import JsonNetworkWarehouse, JsonProjectWarehouse` to the imports (after the `pydantic` import line), then append after `_resolve_root`:

```python
class ComposerWarehouse:
    """Config-driven access to the warehouse backing tz_ps_composer.

    Deliberately uncached: every property access re-resolves
    TZ_PS_COMPOSER_CONFIG and builds a fresh adapter instance. Safe because
    JsonNetworkWarehouse/JsonProjectWarehouse carry no in-memory state - every
    call reads/writes the filesystem directly - so two independently
    constructed instances pointed at the same root behave identically. The
    upside: no reset() is needed, and a test that monkeypatches the env var
    mid-test is picked up on the very next access.
    """

    @property
    def networks(self) -> JsonNetworkWarehouse:
        return JsonNetworkWarehouse(_resolve_root())

    @property
    def projects(self) -> JsonProjectWarehouse:
        return JsonProjectWarehouse(_resolve_root(), self.networks)


warehouse = ComposerWarehouse()
```

Modify `backend/src/tz_ps_composer/__init__.py` to:

```python
"""TZ Power System Composer backend."""

from tz_ps_datawarehouse import (
    LastVersionError,
    NetworkAlreadyExistsError,
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    UnknownNetworkError,
    UnknownProjectError,
    UnknownVersionError,
    VersionHasDerivedVersionsError,
)
from tz_ps_models import ComponentKey, ComponentModel, ComponentType, Framework

from tz_ps_composer.network import Network
from tz_ps_composer.warehouse import InvalidWarehouseConfigError, warehouse

__version__ = "0.1.0"

__all__ = [
    "Framework",
    "ComponentModel",
    "ComponentType",
    "ComponentKey",
    "Network",
    "warehouse",
    "InvalidWarehouseConfigError",
    "LastVersionError",
    "NetworkAlreadyExistsError",
    "ProjectAlreadyExistsError",
    "ProjectHasNetworksError",
    "UnknownNetworkError",
    "UnknownProjectError",
    "UnknownVersionError",
    "VersionHasDerivedVersionsError",
]
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd backend && uv run pytest tests/test_warehouse_config.py -v`
Expected: PASS (all tests in the file green).

- [ ] **Step 5: Lint, typecheck, and commit**

Run: `cd backend && make lint`
Expected: clean.

```bash
cd backend
git add src/tz_ps_composer/warehouse.py src/tz_ps_composer/__init__.py tests/test_warehouse_config.py
git commit -m "Add the ComposerWarehouse singleton and export it from tz_ps_composer"
```

---

### Task 3: `Network.project` property

**Files:**
- Modify: `backend/src/tz_ps_composer/network.py` (insert a `project` property immediately after the existing `version` property, before `name`)
- Test: `backend/tests/test_network.py` (extend)

**Interfaces:**
- Consumes: `NetworkModel.project: str` (already exists, `tz_ps_models`).
- Produces (used by Task 4 and Task 5): `Network.project` get/set property, backed by `self._model.project`.

- [ ] **Step 1: Write the failing tests**

Append to `backend/tests/test_network.py` (after the existing `TestTimesteps` class, at end of file):

```python
class TestProject:
    def test_defaults_to_empty_string(self) -> None:
        n = Network(name="n", framework="acme-fw")
        assert n.project == ""

    def test_setter_and_getter_round_trip(self) -> None:
        n = Network(name="n", framework="acme-fw")
        n.project = "acme"
        assert n.project == "acme"
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd backend && uv run pytest tests/test_network.py::TestProject -v`
Expected: FAIL - `AttributeError: 'Network' object has no attribute 'project'`.

- [ ] **Step 3: Write the implementation**

In `backend/src/tz_ps_composer/network.py`, insert immediately after the existing `version` property (the block that reads `@property\n    def version(self) -> VersionId | None:\n        """The current version id of this network."""\n        return self._version`) and before the `name` property:

```python
    @property
    def project(self) -> str:
        """The project this network belongs to (empty string if not yet assigned)."""
        return self._model.project

    @project.setter
    def project(self, project: str) -> None:
        self._model.project = project
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd backend && uv run pytest tests/test_network.py::TestProject -v`
Expected: PASS.

- [ ] **Step 5: Run the full network test file, lint, and commit**

Run: `cd backend && uv run pytest tests/test_network.py -v && make lint`
Expected: all pass, clean lint.

```bash
cd backend
git add src/tz_ps_composer/network.py tests/test_network.py
git commit -m "Add a project property to Network"
```

---

### Task 4: `Project` class

**Files:**
- Create: `backend/src/tz_ps_composer/project.py`
- Modify: `backend/src/tz_ps_composer/__init__.py` (add `Project` to the imports and `__all__`)
- Test: `backend/tests/test_project.py` (new)

**Interfaces:**
- Consumes: `warehouse: ComposerWarehouse` (Task 2), `Network` with `.project` property/setter (Task 3), `Network.load_model(obj) -> Network` and `Network._model`/`Network._version` (existing, `network.py`), `ProjectModel`/`NetworkKey`/`VersionId`/`VersionInfo` (`tz_ps_models`), `JsonProjectWarehouse`/`JsonNetworkWarehouse`'s `create`/`get`/`list`/`list_networks`/`add_network`/`update`/`get_history` methods (existing, `tz_ps_datawarehouse`).
- Produces (used by Task 5): `Project.create(name, description="") -> Project`, `Project.get(name) -> Project`, `Project.name -> str`, `Project.description -> str`, `Project.list_networks() -> list[NetworkKey]`, `Project.load_network(name, *, version_id=None) -> Network`, `Project.save_network(network, *, title, description="") -> VersionInfo`.

- [ ] **Step 1: Write the failing tests**

Create `backend/tests/test_project.py`:

```python
"""Tests for Project: create/get/list_networks/load_network/save_network."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from tz_ps_datawarehouse import NetworkAlreadyExistsError, UnknownProjectError
from tz_ps_models import NetworkKey

from tz_ps_composer.network import Network
from tz_ps_composer.project import Project

_ENV_VAR = "TZ_PS_COMPOSER_CONFIG"


@pytest.fixture(autouse=True)
def _use_tmp_warehouse(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv(_ENV_VAR, json.dumps({"warehouse": "JSON", "root_path": str(tmp_path)}))


def _network(name: str = "baseline", project: str = "") -> Network:
    network = Network(name=name, framework="acme-fw")
    network.project = project
    return network


class TestCreate:
    def test_create_persists_and_is_gettable(self) -> None:
        Project.create("acme", description="Acme's networks")
        assert Project.get("acme").description == "Acme's networks"

    def test_create_returns_a_project(self) -> None:
        project = Project.create("acme")
        assert project.name == "acme"


class TestGet:
    def test_get_unknown_raises(self) -> None:
        with pytest.raises(UnknownProjectError):
            Project.get("ghost")


class TestListNetworks:
    def test_empty_project_has_no_networks(self) -> None:
        Project.create("acme")
        assert Project.get("acme").list_networks() == []

    def test_lists_saved_networks(self) -> None:
        project = Project.create("acme")
        project.save_network(_network(name="baseline"), title="Initial version")
        assert project.list_networks() == [NetworkKey(project="acme", name="baseline")]


class TestLoadNetwork:
    def test_loads_the_latest_version_and_stamps_the_version_id(self) -> None:
        project = Project.create("acme")
        network = _network(name="baseline")
        info = project.save_network(network, title="v1")
        loaded = project.load_network("baseline")
        assert loaded == network
        assert loaded.version == info.version_id
        assert loaded.project == "acme"

    def test_loads_a_specific_version(self) -> None:
        project = Project.create("acme")
        info = project.save_network(_network(name="baseline"), title="v1")
        loaded = project.load_network("baseline", version_id=info.version_id)
        assert loaded.version == info.version_id

    def test_a_loaded_network_can_be_saved_again_as_an_update(self) -> None:
        project = Project.create("acme")
        project.save_network(_network(name="baseline"), title="v1")
        loaded = project.load_network("baseline")
        second_info = project.save_network(loaded, title="v2")
        assert second_info.version_number == 2


class TestSaveNetwork:
    def test_first_save_creates_the_network(self) -> None:
        project = Project.create("acme")
        network = _network(name="baseline")
        info = project.save_network(network, title="Initial version")
        assert info.version_number == 1
        assert network.version == info.version_id

    def test_second_save_updates_the_existing_network(self) -> None:
        project = Project.create("acme")
        network = _network(name="baseline")
        project.save_network(network, title="v1")
        info = project.save_network(network, title="v2")
        assert info.version_number == 2

    def test_saving_a_network_with_no_project_set_stamps_it(self) -> None:
        project = Project.create("acme")
        network = _network(name="baseline", project="")
        project.save_network(network, title="v1")
        assert network.project == "acme"

    def test_saving_a_network_belonging_to_a_different_project_raises(self) -> None:
        Project.create("acme")
        other = Project.create("other")
        network = _network(name="baseline", project="acme")
        with pytest.raises(ValueError, match="not 'other'"):
            other.save_network(network, title="v1")

    def test_saving_a_duplicate_new_network_raises(self) -> None:
        project = Project.create("acme")
        project.save_network(_network(name="baseline"), title="v1")
        with pytest.raises(NetworkAlreadyExistsError):
            project.save_network(_network(name="baseline"), title="v1 again")
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd backend && uv run pytest tests/test_project.py -v`
Expected: FAIL / ERROR - `ModuleNotFoundError: No module named 'tz_ps_composer.project'`.

- [ ] **Step 3: Write the implementation**

Create `backend/src/tz_ps_composer/project.py`:

```python
"""Project: the primary entry point for creating/loading networks through
the config-driven composer warehouse (see warehouse.py)."""

from __future__ import annotations

from tz_ps_models import NetworkKey, ProjectModel, VersionId, VersionInfo

from tz_ps_composer.network import Network
from tz_ps_composer.warehouse import warehouse


class Project:
    _model: ProjectModel

    def __init__(self, model: ProjectModel) -> None:
        """Internal - use Project.create() or Project.get()."""
        self._model = model

    @classmethod
    def create(cls, name: str, description: str = "") -> Project:
        model = ProjectModel(name=name, description=description)
        warehouse.projects.create(model)
        return cls(model)

    @classmethod
    def get(cls, name: str) -> Project:
        return cls(warehouse.projects.get(name))

    @property
    def name(self) -> str:
        return self._model.name

    @property
    def description(self) -> str:
        return self._model.description

    def list_networks(self) -> list[NetworkKey]:
        return warehouse.projects.list_networks(self.name)

    def load_network(self, name: str, *, version_id: VersionId | None = None) -> Network:
        key = NetworkKey(project=self.name, name=name)
        model = warehouse.networks.get(key, version_id=version_id)
        resolved_id = (
            version_id
            if version_id is not None
            else warehouse.networks.get_history(key)[-1].version_id
        )
        network = Network.load_model(model)
        network.project = self.name
        network._version = resolved_id
        return network

    def save_network(
        self, network: Network, *, title: str, description: str = ""
    ) -> VersionInfo:
        if network.project == "":
            network.project = self.name
        elif network.project != self.name:
            raise ValueError(
                f"network belongs to project {network.project!r}, not {self.name!r}"
            )

        if network.version is None:
            info = warehouse.projects.add_network(
                network._model, title=title, description=description
            )
        else:
            info = warehouse.networks.update(
                network._model,
                title=title,
                description=description,
                parent_version_id=network.version,
            )
        network._version = info.version_id
        return info
```

Modify `backend/src/tz_ps_composer/__init__.py`: add `from tz_ps_composer.project import Project` (after the `Network` import) and add `"Project"` to `__all__` (after `"Network"`).

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd backend && uv run pytest tests/test_project.py -v`
Expected: PASS (all tests green).

- [ ] **Step 5: Lint, typecheck, and commit**

Run: `cd backend && make lint`
Expected: clean. (`network._model`/`network._version` accessed from `project.py` are same-package, single-underscore "internal" attributes - mypy strict does not flag cross-module access to a single-underscore attribute, only name-mangled dunder-prefixed ones, so this passes without a `# type: ignore`.)

```bash
cd backend
git add src/tz_ps_composer/project.py src/tz_ps_composer/__init__.py tests/test_project.py
git commit -m "Add the Project class: create/get/list_networks/load_network/save_network"
```

---

### Task 5: `Network.save()`

**Files:**
- Modify: `backend/src/tz_ps_composer/network.py` (add `save()`; add `VersionInfo` to the existing `tz_ps_models` import)
- Test: `backend/tests/test_network.py` (extend)

**Interfaces:**
- Consumes: `Project.get(name) -> Project` and `Project.save_network(network, *, title, description="") -> VersionInfo` (Task 4).
- Produces: `Network.save(self, *, title, description="") -> VersionInfo`. This is the last task in this plan - nothing downstream depends on it.

- [ ] **Step 1: Write the failing tests**

Append to `backend/tests/test_network.py` (at the end of the file, after `TestProject`):

```python
class TestSave:
    def test_raises_when_project_does_not_exist(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        monkeypatch.setenv(
            "TZ_PS_COMPOSER_CONFIG",
            json.dumps({"warehouse": "JSON", "root_path": str(tmp_path)}),
        )
        n = Network(name="n", framework="acme-fw")
        n.project = "ghost"
        with pytest.raises(UnknownProjectError):
            n.save(title="v1")

    def test_first_save_creates_the_network(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        monkeypatch.setenv(
            "TZ_PS_COMPOSER_CONFIG",
            json.dumps({"warehouse": "JSON", "root_path": str(tmp_path)}),
        )
        Project.create("acme")
        n = Network(name="baseline", framework="acme-fw")
        n.project = "acme"
        info = n.save(title="Initial version")
        assert info.version_number == 1
        assert n.version == info.version_id

    def test_second_save_updates_the_existing_network(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        monkeypatch.setenv(
            "TZ_PS_COMPOSER_CONFIG",
            json.dumps({"warehouse": "JSON", "root_path": str(tmp_path)}),
        )
        Project.create("acme")
        n = Network(name="baseline", framework="acme-fw")
        n.project = "acme"
        n.save(title="v1")
        info = n.save(title="v2")
        assert info.version_number == 2
```

Add these imports to the top of `backend/tests/test_network.py` (alongside the existing ones): `import json`, `from pathlib import Path`, `from tz_ps_datawarehouse import UnknownProjectError`, `from tz_ps_composer.project import Project`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd backend && uv run pytest tests/test_network.py::TestSave -v`
Expected: FAIL - `AttributeError: 'Network' object has no attribute 'save'`.

- [ ] **Step 3: Write the implementation**

In `backend/src/tz_ps_composer/network.py`, add `VersionInfo` to the existing `from tz_ps_models import (...)` block (alongside `VersionId`), then insert a `save` method immediately after `model_dump` and before the `version` property:

```python
    def save(self, *, title: str, description: str = "") -> VersionInfo:
        """Save this network via its project (Project.get(self.project)).

        A network never persisted (version is None) is created; one already
        persisted is updated at its currently-held version. Raises
        UnknownProjectError if self.project doesn't name an existing,
        created project.
        """
        from tz_ps_composer.project import Project  # local import: project.py
        # imports Network at module level, so importing Project here (rather
        # than at the top of this file) avoids a circular import.

        project = Project.get(self.project)
        return project.save_network(self, title=title, description=description)
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd backend && uv run pytest tests/test_network.py -v`
Expected: PASS (entire file green, including the new `TestSave` class).

- [ ] **Step 5: Full verification and commit**

Run, from `backend/`:

```bash
make lint
make lint-imports
make coverage
make maintainability
```

Expected: all four clean/passing (coverage should show the new `warehouse.py`/`project.py` files at or near 100%, and no drop in the overall percentage; maintainability grade A on every file).

```bash
cd backend
git add src/tz_ps_composer/network.py tests/test_network.py
git commit -m "Add Network.save(), delegating through Project"
```

---

## Self-Review Notes

- **Spec coverage:** every section of the design spec has a task - config resolution + error type (Task 1), the singleton + export (Task 2), `Network.project` (Task 3), `Project` (Task 4), `Network.save()` (Task 5). The spec's testing plan's five bullet points are each covered by a task's test file/class.
- **Placeholder scan:** no TBD/TODO; every step has literal code, not a description of code.
- **Type consistency:** `Project.save_network`/`load_network`'s use of `network.version`/`network._version` matches `Network`'s existing `version`/`_version` (Task 3 does not touch these - they already exist). `NetworkKey`, `VersionId`, `VersionInfo`, `ProjectModel` are used with the same import path (`tz_ps_models`) in every task that touches them. `warehouse.projects`/`warehouse.networks` property names are identical across Task 2's implementation and every later task's usage.
- **Fixed during self-review:** Task 1's implementation originally imported `JsonNetworkWarehouse`/`JsonProjectWarehouse` before they were used (dead code ahead of Task 2), and Task 2's test step had a draft with a misplaced helper function. Both are now clean in the text above - Task 1 no longer imports those names, and Task 2's single test block is correct as written.
