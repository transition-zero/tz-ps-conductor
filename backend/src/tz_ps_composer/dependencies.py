"""``TZ_PS_COMPOSER_CONFIG`` holds either JSON or a path to a JSON file. Unset,
``~/tz_ps_composer/config.json`` is read when it exists, otherwise every package falls
back to its own defaults. Individual environment variables do not override it: a
deployment ships its own config.
"""

from __future__ import annotations

import importlib.metadata
import json
import logging
import os
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import TypeVar, cast

from pydantic import ValidationError
from tz_ps_datawarehouse import (
    DurableRunStore,
    GitJSONNetworkWarehouse,
    GitJSONProjectWarehouse,
    JsonNetworkWarehouse,
    JsonProjectWarehouse,
    NetworkWarehouse,
    ProjectWarehouse,
    ResultWarehouse,
    StorageConfig,
    WarehouseKind,
)
from tz_ps_datawarehouse.adapters.outbound.duckdb_result_warehouse import (
    DuckDbResultWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.sqlite_run_store import SqliteRunStore
from tz_ps_durable_runner import DurableConfig
from tz_ps_models import Config
from tz_ps_models.framework import Framework
from tz_ps_ports import FILE_LOADER_ENTRY_POINT_GROUP, FileLoader
from tz_ps_runner import Runner, SolverRegistry

from tz_ps_composer.durability import (
    DurableRunnerRequest,
    start_durable_runner,
    stop_durable_runner,
)
from tz_ps_composer.errors import InvalidConfigError
from tz_ps_composer.logging_config import LoggingConfig, configure_logging

logger = logging.getLogger(__name__)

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


FRAMEWORK_ENTRY_POINT_GROUP = "tz_ps_composer.frameworks"
_frameworks_discovered = False


def get_file_loader(framework_name: str) -> FileLoader:
    """The file reader a framework advertises, for reading a network file off disk.

    Resolved by entry point rather than imported, for the same reason
    ``discover_frameworks`` is: this package must work with whichever frameworks a
    deployment installed, and naming one would break every deployment that installed
    a different one. The `composer does not know about frameworks` import contract is
    what holds that.

    An extra that is not installed and a framework that has no reader look the same
    from here - no entry point - so both are reported as a missing installation.

    The entry point is matched the way ``Framework.get`` matches a framework name, by
    tidied spelling. A framework's own name and the key it advertises its reader under
    are written by different hands - `PyPSA` against `pypsa` - and comparing them
    exactly reports an installed reader as missing.
    """
    # Tidied on both sides, the way Framework.get matches a framework name. A name that
    # is blank once tidied matches no entry point and so reports as missing, which is the
    # answer Framework.get gives rather than raising for a caller to handle.
    wanted = framework_name.strip().lower()
    for entry_point in importlib.metadata.entry_points(group=FILE_LOADER_ENTRY_POINT_GROUP):
        if entry_point.name.strip().lower() == wanted:
            return _loaded(entry_point, framework_name)
    raise ImportError(
        f"no file importer is installed for framework {framework_name!r}; "
        f"the '{framework_name}' extra installs it"
    )


def _loaded(entry_point: importlib.metadata.EntryPoint, framework_name: str) -> FileLoader:
    try:
        return cast(FileLoader, entry_point.load())
    except ModuleNotFoundError as exc:
        raise ImportError(
            f"the file importer for framework {framework_name!r} is installed but the "
            f"runtime it needs is not; the '{framework_name}' extra installs it"
        ) from exc


def discover_frameworks() -> None:
    """Register every installed framework, once per process.

    A network names its framework as a string and the model resolves it from a
    registry, so something has to fill that registry. It cannot be the packages
    themselves - nothing imports them, because the import-linter contracts stop
    anything above the framework layer naming one - so they advertise themselves
    by entry point and this loads them.

    A framework that fails to load is logged and skipped rather than stopping
    the process: one broken plugin should not take the others with it.
    """
    global _frameworks_discovered
    with _lock:
        if _frameworks_discovered:
            return
        found = list(importlib.metadata.entry_points(group=FRAMEWORK_ENTRY_POINT_GROUP))
        for entry_point in found:
            try:
                Framework.register(entry_point.load()())
            except Exception:
                logger.exception("skipping framework plugin %r", entry_point.name)
        if not found:
            # A plugin that fails to load is logged by the except above. One that
            # was never installed reaches neither, and the symptom is the same:
            # every default resolves to nothing and the value-kind check stops.
            logger.warning(
                "no framework packages found under %r: a network naming one will "
                "resolve its defaults to nothing",
                FRAMEWORK_ENTRY_POINT_GROUP,
            )
        _frameworks_discovered = True


def get_config(config_type: type[ConfigType]) -> ConfigType:
    entry = _raw_sections().get(config_type.key, {})
    try:
        return config_type.model_validate(entry)
    except ValidationError as exc:
        raise InvalidConfigError(f"invalid {config_type.key!r} config: {exc}") from exc


def get_runner() -> Runner:
    global _runner
    # Logging first: a framework that fails to load is reported by
    # discover_frameworks, and would otherwise go to bare stderr.
    configure_logging(get_config(LoggingConfig))
    discover_frameworks()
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
    # Logging first: a framework that fails to load is reported by
    # discover_frameworks, and would otherwise go to bare stderr.
    configure_logging(get_config(LoggingConfig))
    discover_frameworks()
    with _lock:
        if _warehouse is None:
            _warehouse = build_warehouse()
        return _warehouse


def reset_dependencies() -> None:
    """For tests: the config file is read once, so point the env var then call this."""
    global _sections, _warehouse, _frameworks_discovered
    with _lock:
        stop_runner()
        _frameworks_discovered = False
        _sections = None
        _warehouse = None


def build_runner() -> Runner:
    storage = get_config(StorageConfig)
    return start_durable_runner(
        DurableRunnerRequest(
            storage=storage,
            runs=build_run_store(storage),
            results=build_result_warehouse(storage),
            solvers=build_solvers(),
            config=get_config(DurableConfig),
        )
    )


def build_solvers() -> SolverRegistry:
    solvers = SolverRegistry()
    solvers.discover()
    return solvers


def build_run_store(storage: StorageConfig) -> DurableRunStore:
    """The one place a storage backend is named; `kind` gains a branch when a
    second one exists."""
    return SqliteRunStore(storage.jobs_url())


def build_result_warehouse(storage: StorageConfig) -> ResultWarehouse:
    """The one place the results backend is named."""
    return DuckDbResultWarehouse(storage.results_path())


def build_warehouse() -> ComposerWarehouse:
    configure_logging(get_config(LoggingConfig))
    storage = get_config(StorageConfig)
    if storage.warehouse_kind is WarehouseKind.GIT:
        return _build_git_warehouse(storage)
    return _build_non_versioned_warehouse(storage)


def _build_git_warehouse(storage: StorageConfig) -> ComposerWarehouse:
    root = storage.resolved_root_path()
    networks = GitJSONNetworkWarehouse(
        root, storage.max_inline_series_length, storage.duckdb_limits()
    )
    return ComposerWarehouse(networks=networks, projects=GitJSONProjectWarehouse(root, networks))


def _build_non_versioned_warehouse(storage: StorageConfig) -> ComposerWarehouse:
    root = storage.resolved_root_path()
    networks = JsonNetworkWarehouse(root, storage.max_inline_series_length, storage.duckdb_limits())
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
