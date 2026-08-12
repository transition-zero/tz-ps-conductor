"""``TZ_PS_COMPOSER_CONFIG`` holds either JSON or a path to a JSON file. Unset,
``~/tz_ps_composer/config.json`` is read when it exists, otherwise every package falls
back to its own defaults. Individual environment variables do not override it: a
deployment ships its own config.
"""

from __future__ import annotations

import json
import os
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import TypeVar

from pydantic import ValidationError
from tz_ps_datawarehouse import (
    DurableJobStore,
    GitJSONNetworkWarehouse,
    GitJSONProjectWarehouse,
    JsonNetworkWarehouse,
    JsonProjectWarehouse,
    NetworkWarehouse,
    ProjectWarehouse,
    StorageConfig,
    WarehouseKind,
)
from tz_ps_datawarehouse.adapters.outbound.sqlite_job_store import SqliteJobStore
from tz_ps_durable_runner import DurableConfig
from tz_ps_models import Config
from tz_ps_runner import Runner, SolverRegistry

from tz_ps_composer.durability import (
    DurableRunnerRequest,
    start_durable_runner,
    stop_durable_runner,
)
from tz_ps_composer.errors import InvalidConfigError
from tz_ps_composer.logging_config import LoggingConfig, configure_logging

ENV_VAR = "TZ_PS_COMPOSER_CONFIG"
DEFAULT_CONFIG_DIRECTORY = "~/tz_ps_composer"
DEFAULT_CONFIG_FILENAME = "config.json"
# Delete once no deployment still ships a config predating the `storage` rename.
REPLACED_KEY = "warehouse"
REPLACEMENT_KEY = "storage"

ConfigType = TypeVar("ConfigType", bound=Config)

# Reentrant: get_warehouse() holds it and build_warehouse() re-enters via get_config().
_lock = threading.RLock()
_sections: dict[str, object] | None = None
_runner: Runner | None = None
_warehouse: ComposerWarehouse | None = None


def get_config(config_type: type[ConfigType]) -> ConfigType:
    entry = _raw_sections().get(config_type.key, {})
    try:
        return config_type.model_validate(entry)
    except ValidationError as exc:
        raise InvalidConfigError(f"invalid {config_type.key!r} config: {exc}") from exc


def get_runner() -> Runner:
    global _runner
    # Sync FastAPI endpoints resolve this from a threadpool, so without the lock two
    # cold-start requests each build a Runner and one of them loses its jobs.
    with _lock:
        if _runner is None:
            _runner = build_runner()
        return _runner


def stop_runner() -> None:
    global _runner
    with _lock:
        stop_durable_runner()
        _runner = None


def get_warehouse() -> ComposerWarehouse:
    global _warehouse
    with _lock:
        if _warehouse is None:
            _warehouse = build_warehouse()
        return _warehouse


def reset_dependencies() -> None:
    """For tests: the config file is read once, so point the env var then call this."""
    global _sections, _warehouse
    with _lock:
        stop_runner()
        _sections = None
        _warehouse = None


def build_runner() -> Runner:
    storage = get_config(StorageConfig)
    return start_durable_runner(
        DurableRunnerRequest(
            storage=storage,
            jobs=build_job_store(storage),
            solvers=build_solvers(),
            config=get_config(DurableConfig),
        )
    )


def build_solvers() -> SolverRegistry:
    solvers = SolverRegistry()
    solvers.discover()
    return solvers


def build_job_store(storage: StorageConfig) -> DurableJobStore:
    """The one place a storage backend is named; `kind` gains a branch when a
    second one exists."""
    return SqliteJobStore(storage.jobs_url())


def build_warehouse() -> ComposerWarehouse:
    configure_logging(get_config(LoggingConfig))
    storage = get_config(StorageConfig)
    root = storage.resolved_root_path()
    if storage.warehouse_kind is WarehouseKind.GIT:
        return _build_git_warehouse(root)
    return _build_non_versioned_warehouse(root)


def _build_git_warehouse(root: Path) -> ComposerWarehouse:
    networks = GitJSONNetworkWarehouse(root)
    return ComposerWarehouse(networks=networks, projects=GitJSONProjectWarehouse(root, networks))


def _build_non_versioned_warehouse(root: Path) -> ComposerWarehouse:
    networks = JsonNetworkWarehouse(root)
    return ComposerWarehouse(networks=networks, projects=JsonProjectWarehouse(root, networks))


@dataclass(frozen=True)
class ComposerWarehouse:
    networks: NetworkWarehouse
    projects: ProjectWarehouse


def _raw_sections() -> dict[str, object]:
    global _sections
    with _lock:
        if _sections is None:
            _sections = _read_sections()
        return _sections


def _read_sections() -> dict[str, object]:
    raw = os.environ.get(ENV_VAR)
    return _read_default_file() if raw is None else _validated_sections(_parse(raw))


def _read_default_file() -> dict[str, object]:
    path = Path(DEFAULT_CONFIG_DIRECTORY).expanduser() / DEFAULT_CONFIG_FILENAME
    return _validated_sections(_read_json_file(path, str(path))) if path.is_file() else {}


def _parse(raw: str) -> object:
    """``raw`` is either JSON or a path to a JSON file."""
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return _read_json_file(Path(raw).expanduser(), raw)


def _read_json_file(path: Path, raw: str) -> object:
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as exc:
        raise InvalidConfigError(
            f"{ENV_VAR} is neither valid JSON nor a readable file path: {raw!r}"
        ) from exc
    try:
        return json.loads(text) if text.strip() else {}
    except json.JSONDecodeError as exc:
        raise InvalidConfigError(
            f"{ENV_VAR} points at {raw!r}, which does not contain valid JSON"
        ) from exc


def _validated_sections(parsed: object) -> dict[str, object]:
    if not isinstance(parsed, dict):
        raise InvalidConfigError(f"{ENV_VAR} must resolve to a mapping of config keys")
    # An unclaimed key is ignored by design, so a stale section would silently fall
    # back to defaults and move where the service reads and writes.
    if REPLACED_KEY in parsed:
        raise InvalidConfigError(f"config key {REPLACED_KEY!r} was replaced by {REPLACEMENT_KEY!r}")
    return parsed
