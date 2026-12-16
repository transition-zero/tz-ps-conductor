"""``TZ_PS_CONDUCTOR_CONFIG`` holds either JSON or a path to a JSON file. Unset,
``~/tz-ps-conductor/config.json`` is read when it exists, otherwise every package falls
back to its own defaults. Individual environment variables do not override it: a
deployment ships its own config.
"""

from __future__ import annotations

import functools
import importlib.metadata
import json
import logging
import os
import threading
from pathlib import Path
from typing import TYPE_CHECKING, TypeVar, cast

import tz_ps_datawarehouse as datawarehouse
from pydantic import ValidationError
from tz_ps_datawarehouse import (
    ExportStore,
    ImportStore,
    Persistence,
    StorageConfig,
    Warehouse,
    WarehouseKind,
    WorkflowRunStore,
    build_solved_network_writer,
)
from tz_ps_durable_runner import (
    DbosExportExecutor,
    DbosImportExecutor,
    DbosScheduledJobSubmitter,
    DbosWorkflowRunExecutor,
    DurableConfig,
)
from tz_ps_local_objectstore import LocalObjectStore
from tz_ps_models import Config
from tz_ps_models.framework import Framework
from tz_ps_ports import (
    ExportExecutor,
    ImportExecutor,
    ImportSteps,
    NetworkFileFormat,
    ObjectStore,
    ScheduledJobs,
    ScheduledJobSubmitter,
    SolverDependencies,
    WorkflowRunExecutor,
    WorkflowRuns,
)
from tz_ps_runner import (
    HandoverSpace,
    LocalProcessExporter,
    LocalProcessSolver,
    Runner,
    SolveProcessSettings,
    SolverRegistry,
    discard_left_solve_directories,
)

from tz_ps_conductor.capabilities import (
    Capabilities,
    CapabilityReason,
    build_mcp_server_capability,
    build_network_files,
    build_network_history,
    build_run_measures,
    build_workflow_runs,
)
from tz_ps_conductor.compute_config import SOLVE_PROCESS_DIRECTORY, ComputeConfig, MemoryLimits
from tz_ps_conductor.durability import (
    DurableRunnerDependencies,
    start_durable_runner,
    stop_durable_runner,
)
from tz_ps_conductor.errors import InvalidConfigError
from tz_ps_conductor.export_space import ExportSpace
from tz_ps_conductor.figures_backfill import FiguresBackfill
from tz_ps_conductor.gurobi_config import GurobiConfig, configure_gurobi
from tz_ps_conductor.import_staging import IMPORT_STAGING_DIRECTORY, ImportStagingSpace
from tz_ps_conductor.logging_config import FileLoggingConfig, LoggingConfig, configure_logging
from tz_ps_conductor.measures_backfill import (
    MEASURES_JOB,
    MeasuresBackfill,
    build_measures_retry_token,
)
from tz_ps_conductor.network_file_formats import discover_network_file_formats
from tz_ps_conductor.parsed_networks import ParsedNetworks
from tz_ps_conductor.planned_reads import PlannedReads
from tz_ps_conductor.read_limits import ReadBudget, ReadLimits
from tz_ps_conductor.root_lock import RootLock
from tz_ps_conductor.series_patch import SeriesStagingSpace
from tz_ps_conductor.telemetry import stop_telemetry
from tz_ps_conductor.visible_memory import read_visible_memory_bytes

if TYPE_CHECKING:
    from tz_ps_conductor.network_exports import NetworkExports
    from tz_ps_conductor.project import ProjectFactory
    from tz_ps_conductor.tidy_up_jobs import TidyUpPace
    from tz_ps_conductor.value_queries import PlannedRead

logger = logging.getLogger(__name__)

ENV_VAR = "TZ_PS_CONDUCTOR_CONFIG"
DEFAULT_CONFIG_DIRECTORY = "~/tz-ps-conductor"
DEFAULT_CONFIG_FILENAME = "config.json"
LOG_DIRECTORY = "logs"
LOG_FILENAME = "tz-ps-conductor.log"
# Delete once no deployment still ships a config predating the `storage` rename.
REPLACED_KEY = "warehouse"
REPLACEMENT_KEY = "storage"

ConfigType = TypeVar("ConfigType", bound=Config)

# Reentrant: get_persistence() holds it and build_persistence() re-enters via get_config().
_lock = threading.RLock()
_sections: dict[str, object] | None = None
_runner: Runner | None = None
_persistence: Persistence | None = None
_object_store: ObjectStore | None = None
_parsed_networks: ParsedNetworks | None = None
_planned_reads: PlannedReads[PlannedRead] | None = None
_read_limits: ReadLimits | None = None
_read_budget: ReadBudget | None = None
_measures_retry_token: str | None = None
_root_lock: RootLock | None = None
_network_file_formats: tuple[NetworkFileFormat, ...] | None = None
_workflow_engine: WorkflowRuns | None = None
_workflow_engine_discovered = False


FRAMEWORK_ENTRY_POINT_GROUP = "tz_ps_conductor.frameworks"
WORKFLOW_RUNS_ENTRY_POINT_GROUP = "tz_ps_conductor.workflow_runs"
_frameworks_discovered = False
_frameworks_discovering = False


def get_network_file_formats() -> tuple[NetworkFileFormat, ...]:
    global _network_file_formats
    with _lock:
        if _network_file_formats is None:
            _network_file_formats = discover_network_file_formats()
        return _network_file_formats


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
    global _frameworks_discovered, _frameworks_discovering
    with _lock:
        # _lock is re-entrant, so a plugin reading the registry while it loads reaches
        # here on the same thread before _frameworks_discovered is set. Setting that
        # flag early instead would stop a failed entry_points() call being retried.
        if _frameworks_discovered or _frameworks_discovering:
            return
        _frameworks_discovering = True
        try:
            _register_installed_frameworks()
            _frameworks_discovered = True
        finally:
            _frameworks_discovering = False


def _register_installed_frameworks() -> None:
    found = list(importlib.metadata.entry_points(group=FRAMEWORK_ENTRY_POINT_GROUP))
    for entry_point in found:
        try:
            Framework.register(entry_point.load()())
        except Exception:
            logger.exception("skipping framework plugin %r", entry_point.name)
    if not found:
        # A plugin that fails to load is logged by the except above. One that
        # was never installed reaches neither, and the symptom is the same: no
        # component types, so nothing declares a value kind and that check stops.
        logger.warning(
            "no framework packages found under %r: stored networks will load with "
            "every component degraded to a generic one and no value kind checked, "
            "and any series written afterwards will be refused as not "
            "series-capable. Install the package of each framework "
            "your networks use.",
            FRAMEWORK_ENTRY_POINT_GROUP,
        )


def find_workflow_engine() -> WorkflowRuns | None:
    """The one engine of this process, so the runner and the capability cannot answer
    differently, and a package that fails to load is reported once rather than on each read.
    ``None`` when no package announces one."""
    global _workflow_engine, _workflow_engine_discovered
    with _lock:
        if not _workflow_engine_discovered:
            _workflow_engine = discover_workflow_runs(get_workflow_run_store(), get_object_store())
            _workflow_engine_discovered = True
        return _workflow_engine


def discover_workflow_runs(
    workflow_run_store: WorkflowRunStore, object_store: ObjectStore
) -> WorkflowRuns | None:
    """The workflow engine, which ``tz_ps_workflow`` announces because this package may not
    import it. The entry point names a callable that takes the two stores and answers the
    engine. ``None`` when no package announces one, or when it fails to load; a run that
    reaches a runtime with none waits and never runs."""
    found = sorted(
        importlib.metadata.entry_points(group=WORKFLOW_RUNS_ENTRY_POINT_GROUP),
        key=lambda entry_point: entry_point.name,
    )
    if len(found) > 1:
        logger.warning(
            "%d packages announce a workflow engine under %r; using %r",
            len(found),
            WORKFLOW_RUNS_ENTRY_POINT_GROUP,
            found[0].value,
        )
    if not found:
        return None
    return _load_workflow_runs(found[0], workflow_run_store, object_store)


def _load_workflow_runs(
    entry_point: importlib.metadata.EntryPoint,
    workflow_run_store: WorkflowRunStore,
    object_store: ObjectStore,
) -> WorkflowRuns | None:
    try:
        return cast(WorkflowRuns, entry_point.load()(workflow_run_store, object_store))
    except Exception:
        logger.exception("skipping the workflow engine %r", entry_point.value)
        return None


def get_config(config_type: type[ConfigType]) -> ConfigType:
    entry = _read_raw_sections().get(config_type.key, {})
    try:
        return config_type.model_validate(entry)
    except ValidationError as exc:
        raise InvalidConfigError(f"invalid {config_type.key!r} config: {exc}") from exc


def _discover_on_first_lookup() -> None:
    if _frameworks_discovered:
        return
    # Logging first, as get_runner does: a framework that fails to load is reported by
    # discover_frameworks, and would otherwise go to bare stderr. A bad config must not
    # fail a registry read, and would fail it on every read after, because nothing is
    # discovered; get_runner and get_warehouse still raise it.
    try:
        configure_logging(build_logging_config())
    except (InvalidConfigError, OSError) as exc:
        logger.warning("discovering frameworks without the configured logging: %s", exc)
    discover_frameworks()


Framework.set_discovery(_discover_on_first_lookup)


def get_runner() -> Runner:
    return start_runner()


def start_runner(*, submits_the_jobs_due_at_start: bool = True) -> Runner:
    """``submits_the_jobs_due_at_start`` counts only on the call that builds the runner; a
    runner already started is answered as it is."""
    global _runner
    # Logging first: a framework that fails to load is reported by
    # discover_frameworks, and would otherwise go to bare stderr.
    configure_logging(build_logging_config())
    discover_frameworks()
    # Sync FastAPI endpoints resolve this from a threadpool, so without the lock two
    # cold-start requests each build a Runner and one of them loses its jobs.
    with _lock:
        if _runner is None:
            _runner = build_runner(submits_the_jobs_due_at_start=submits_the_jobs_due_at_start)
        return _runner


def stop_runner() -> None:
    global _runner
    with _lock:
        stop_durable_runner()
        _runner = None


def run_measures_backfill() -> None:
    """Gives every stored version the measures its framework declares and it lacks, and
    answers once no version lacks one. ``ci_scripts/build_elec_scale_fixture.py`` fills a
    storage root with it, so a measure case reads the rows a backfill wrote. The service
    does the same work on the scheduled job instead, two minutes at a time."""
    backfill = _build_measures_backfill()
    while backfill.find_next_version_missing_measures() is not None:
        # A firing's window closes with work still left, and the call after it opens one
        # of its own, so a part that answers False here is not the end of the work.
        backfill.run_scheduled_job(MEASURES_JOB.name)


def _build_measures_backfill() -> MeasuresBackfill:
    storage = get_config(StorageConfig)
    object_store = get_object_store()
    return MeasuresBackfill(
        get_warehouse(),
        build_solvers(storage, object_store),
        HandoverSpace(object_store, build_solved_network_writer(storage)),
        get_measures_retry_token(),
    )


def get_persistence() -> Persistence:
    global _persistence
    # Logging first: a framework that fails to load is reported by
    # discover_frameworks, and would otherwise go to bare stderr.
    configure_logging(build_logging_config())
    discover_frameworks()
    with _lock:
        if _persistence is None:
            _persistence = build_persistence()
        return _persistence


def get_warehouse() -> Warehouse:
    return get_persistence().warehouse


def stop_persistence() -> None:
    global _persistence, _workflow_engine, _workflow_engine_discovered
    with _lock:
        if _persistence is not None:
            _persistence.stop()
        _persistence = None
        # The engine holds the workflow run store this persistence built, so a kept engine
        # would read through a store that has stopped.
        _workflow_engine = None
        _workflow_engine_discovered = False


def start_root_lock() -> None:
    """Raises StorageRootInUseError while another process holds the configured root."""
    global _root_lock
    with _lock:
        if _root_lock is None:
            storage = get_config(StorageConfig)
            _root_lock = RootLock(storage.resolved_root_path, storage.state_path)


def stop_root_lock() -> None:
    global _root_lock
    with _lock:
        if _root_lock is not None:
            _root_lock.stop()
        _root_lock = None


def get_object_store() -> ObjectStore:
    global _object_store
    with _lock:
        if _object_store is None:
            _object_store = build_object_store(get_config(StorageConfig))
        return _object_store


def get_parsed_networks() -> ParsedNetworks:
    """One per process, so a page of charts against one version parses it once."""
    global _parsed_networks
    with _lock:
        if _parsed_networks is None:
            _parsed_networks = ParsedNetworks()
        return _parsed_networks


def get_planned_reads() -> PlannedReads[PlannedRead]:
    """One per process, so a page of charts asked again plans none of its formulas."""
    global _planned_reads
    with _lock:
        if _planned_reads is None:
            _planned_reads = PlannedReads()
        return _planned_reads


def get_read_limits() -> ReadLimits:
    global _read_limits
    with _lock:
        if _read_limits is None:
            _read_limits = build_read_limits(get_config(StorageConfig))
        return _read_limits


def build_read_limits(storage: StorageConfig) -> ReadLimits:
    return ReadLimits(storage.read_memory_budget_bytes, storage.duckdb_memory_limit_bytes)


def get_read_budget() -> ReadBudget:
    """One per process. A value query waits here for its bytes before its storage reads, so
    a read that does not fit waits without holding a thread."""
    global _read_budget
    limits = get_read_limits()
    with _lock:
        if _read_budget is None:
            _read_budget = build_read_budget(limits)
        return _read_budget


def build_read_budget(limits: ReadLimits) -> ReadBudget:
    return ReadBudget(limits.budget_bytes)


def get_measures_retry_token() -> str:
    """The measures job and every read of a measure's status take this one token, because a
    read that built its own would answer a state the job does not."""
    global _measures_retry_token
    with _lock:
        if _measures_retry_token is None:
            _measures_retry_token = build_measures_retry_token()
        return _measures_retry_token


def get_series_staging_space() -> SeriesStagingSpace:
    return SeriesStagingSpace(get_object_store(), get_config(StorageConfig).duckdb_limits)


def get_import_store() -> ImportStore:
    return get_persistence().import_store


def get_export_store() -> ExportStore:
    return get_persistence().export_store


def get_workflow_run_store() -> WorkflowRunStore:
    return get_persistence().workflow_run_store


def get_import_staging_space() -> ImportStagingSpace:
    root = get_config(StorageConfig).resolved_root_path
    return ImportStagingSpace(root / IMPORT_STAGING_DIRECTORY)


def get_workflow_run_executor() -> WorkflowRunExecutor:
    # The executor enqueues into the durable runtime, which only get_runner() starts.
    get_runner()
    return DbosWorkflowRunExecutor()


def get_import_executor() -> ImportExecutor:
    # The executor enqueues into the durable runtime, which only get_runner() starts.
    get_runner()
    return DbosImportExecutor(get_import_store())


def get_scheduled_job_submitter() -> ScheduledJobSubmitter:
    # The submitter enqueues into the durable runtime, which only get_runner() starts.
    get_runner()
    return DbosScheduledJobSubmitter()


def get_export_executor() -> ExportExecutor:
    # The executor enqueues into the durable runtime, which only get_runner() starts.
    get_runner()
    return DbosExportExecutor(get_export_store())


def get_export_space() -> ExportSpace:
    return ExportSpace(get_object_store())


def clear_dependencies() -> None:
    """For tests: the config file is read once, so point the env var then call this."""
    global _sections, _object_store, _frameworks_discovered, _network_file_formats
    global _parsed_networks, _planned_reads, _read_limits, _read_budget
    global _measures_retry_token
    global _workflow_engine, _workflow_engine_discovered
    with _lock:
        try:
            stop_runner()
        finally:
            try:
                stop_persistence()
                stop_telemetry()
            finally:
                stop_root_lock()
                _frameworks_discovered = False
                _network_file_formats = None
                _sections = None
                _object_store = None
                _parsed_networks = None
                _planned_reads = None
                _read_limits = None
                _read_budget = None
                _measures_retry_token = None
                _workflow_engine = None
                _workflow_engine_discovered = False


def build_logging_config() -> LoggingConfig:
    """A document that names no ``file``, or a ``file`` with no ``path``, logs under the
    storage root; ``"file": null`` is how a deployment turns file logging off, so absent
    and null must stay distinct."""
    config = get_config(LoggingConfig)
    named = config.file if "file" in config.model_fields_set else FileLoggingConfig()
    if named is None or named.path is not None:
        return config
    path = get_config(StorageConfig).resolved_root_path / LOG_DIRECTORY / LOG_FILENAME
    return config.model_copy(update={"file": named.model_copy(update={"path": str(path)})})


def build_runner(*, submits_the_jobs_due_at_start: bool = True) -> Runner:
    storage = get_config(StorageConfig)
    return start_durable_runner(
        _build_durable_runner_dependencies(storage, get_object_store()),
        submits_the_jobs_due_at_start=submits_the_jobs_due_at_start,
    )


def build_object_store(storage: StorageConfig) -> ObjectStore:
    """The one store the warehouse, the runner and every solver read and write through.

    This is the only package that may name an object store adapter.
    """
    return LocalObjectStore(storage.object_store_path)


def build_solvers(storage: StorageConfig, object_store: ObjectStore) -> SolverRegistry:
    """Each solver solves in a process of its own; the one created here answers only
    whether it is provisioned and which options it offers."""
    settings = build_solve_process_settings(storage)
    discard_left_solve_directories(settings.work_directory)
    gurobi_licence_file = configure_gurobi(get_config(GurobiConfig))
    solvers = SolverRegistry(
        build_solver_dependencies(storage, object_store, gurobi_licence_file),
        lambda solver: LocalProcessSolver(solver, settings),
    )
    solvers.discover()
    return solvers


def build_solve_process_settings(storage: StorageConfig) -> SolveProcessSettings:
    # Imported here because both modules import this one.
    from tz_ps_conductor.export_process import build_prepared_export
    from tz_ps_conductor.solve_process import build_prepared_measures, build_prepared_solve

    limits = build_memory_limits()
    return SolveProcessSettings(
        build_prepared_solve=functools.partial(build_prepared_solve, storage),
        build_prepared_measures=functools.partial(build_prepared_measures, storage),
        build_prepared_export=functools.partial(build_prepared_export, storage),
        work_directory=storage.resolved_root_path / SOLVE_PROCESS_DIRECTORY,
        memory_limit_bytes=limits.solve_memory_limit_bytes,
        measures_memory_limit_bytes=limits.measures_memory_limit_bytes,
        poll_seconds=get_config(DurableConfig).cancel_poll_seconds,
    )


def build_solver_dependencies(
    storage: StorageConfig, object_store: ObjectStore, gurobi_licence_file: Path | None = None
) -> SolverDependencies:
    """A budget always, never ``None``: DuckDB left alone takes most of the machine."""
    limits = build_memory_limits().build_limits(storage.resolved_root_path)
    return SolverDependencies(
        object_store,
        limits,
        get_config(DurableConfig).log_poll_seconds,
        gurobi_licence_file,
    )


def build_memory_limits() -> MemoryLimits:
    """The solve process calls this too, through the config it inherits, so it must read
    nothing that process cannot."""
    return get_config(ComputeConfig).calculate_memory_limits(
        get_config(DurableConfig).worker_concurrency, read_visible_memory_bytes()
    )


def read_takeover_seconds() -> float:
    """How long a process's work waits for it after its last beat. A caller below the root
    takes this value, never the config it comes from."""
    return get_config(DurableConfig).takeover_seconds


def _build_durable_runner_dependencies(
    storage: StorageConfig, object_store: ObjectStore
) -> DurableRunnerDependencies:
    solvers = build_solvers(storage, object_store)
    handover = HandoverSpace(object_store, build_solved_network_writer(storage))
    return DurableRunnerDependencies(
        storage=storage,
        object_store=object_store,
        runs=get_persistence().run_store,
        warehouse=get_warehouse(),
        solvers=solvers,
        handover=handover,
        config=get_config(DurableConfig),
        imports=_build_import_steps(),
        import_store=get_import_store(),
        exports=build_network_exports(DbosExportExecutor(get_export_store())),
        export_store=get_export_store(),
        export_space=get_export_space(),
        workflow_runs=find_workflow_engine(),
        workflow_run_store=get_workflow_run_store(),
        heartbeats=get_persistence().heartbeat_store,
        scheduled_jobs=_find_scheduled_jobs(_build_tidy_up_jobs(solvers, handover)),
        executor_mark=_root_lock,
    )


def _build_tidy_up_jobs(
    solvers: SolverRegistry, handover: HandoverSpace
) -> tuple[ScheduledJobs, ...]:
    # Imported here because tidy_up_jobs reaches project.py, which imports this module.
    from tz_ps_conductor.tidy_up_jobs import TidyUpJobs

    return (
        MeasuresBackfill(get_warehouse(), solvers, handover, get_measures_retry_token()),
        FiguresBackfill(get_warehouse(), get_series_staging_space()),
        TidyUpJobs(_build_project_factory(), get_read_budget(), _build_tidy_up_pace()),
    )


def _build_tidy_up_pace() -> TidyUpPace:
    from tz_ps_conductor.tidy_up_jobs import TidyUpPace

    held = get_config(ComputeConfig)
    return TidyUpPace(held.tidy_up_seconds, held.tidy_up_pause_multiple)


def _build_project_factory() -> ProjectFactory:
    # Imported here because project.py imports this module.
    from tz_ps_conductor.project import Project

    return Project.build_factory(
        get_warehouse(),
        get_series_staging_space(),
        get_parsed_networks(),
        get_planned_reads(),
        get_read_limits(),
    )


def _find_scheduled_jobs(conductor_jobs: tuple[ScheduledJobs, ...]) -> tuple[ScheduledJobs, ...]:
    # Only the process that owns the storage root runs them: a notebook's run stops with it.
    if _root_lock is None:
        return ()
    providers = (get_persistence().scheduled_jobs, *conductor_jobs)
    return tuple(provider for provider in providers if provider is not None)


def _build_import_steps() -> ImportSteps:
    # Imported here because network_imports reaches project.py, which imports this module.
    from tz_ps_conductor.network_imports import NetworkImports

    store = get_import_store()
    return NetworkImports(
        projects=_build_project_factory(),
        store=store,
        staging=get_import_staging_space(),
        executor=DbosImportExecutor(store),
        jobs=DbosScheduledJobSubmitter(),
    )


def build_network_exports(executor: ExportExecutor) -> NetworkExports:
    # Imported here because network_exports reaches project.py, which imports this module.
    from tz_ps_conductor.network_exports import NetworkExports

    return NetworkExports(
        projects=_build_project_factory(),
        networks=get_warehouse().networks,
        store=get_export_store(),
        space=get_export_space(),
        formats=get_network_file_formats(),
        exporter=LocalProcessExporter(build_solve_process_settings(get_config(StorageConfig))),
        executor=executor,
    )


def build_persistence() -> Persistence:
    configure_logging(build_logging_config())
    storage = _build_warehouse_storage_config()
    location = datawarehouse.build_log_location(storage)
    logger.info("opening a %s warehouse at %s", storage.warehouse_kind, location)
    return datawarehouse.build_persistence(
        datawarehouse.WarehouseDependencies(
            storage=storage,
            object_store=get_object_store(),
            log_cap=get_config(DurableConfig).log_cap,
        )
    )


def _build_warehouse_storage_config() -> StorageConfig:
    """Only a kind the document leaves unnamed falls back: one that names GIT asked for
    it, and still gets GitNotInstalledError from the library."""
    storage = get_config(StorageConfig)
    if not _is_git_fallback(storage):
        return storage
    logger.warning(
        "git is not installed, so the warehouse is %s and keeps one version of each "
        "network; install git, or set storage.warehouse_kind, to choose",
        WarehouseKind.NON_VERSIONED.value,
    )
    return StorageConfig.model_validate(
        storage.model_dump(exclude={"warehouse_settings"})
        | {"warehouse_kind": WarehouseKind.NON_VERSIONED}
    )


def _is_git_fallback(storage: StorageConfig) -> bool:
    """Settings that set nothing but their defaults, such as ``{}``, ask for no kind."""
    return (
        "warehouse_kind" not in storage.model_fields_set
        and not storage.warehouse_settings.model_dump(exclude_defaults=True)
        and not datawarehouse.is_git_installed()
    )


def build_capabilities(
    *,
    serves_mcp: bool = False,
    mcp_own_port: int | None = None,
    mcp_failure: str | None = None,
    mcp_allows_deletes: bool = False,
) -> Capabilities:
    reason = (
        CapabilityReason.GIT_NOT_INSTALLED
        if _is_git_fallback(get_config(StorageConfig))
        else CapabilityReason.CONFIGURED
    )
    networks = get_warehouse().networks
    return Capabilities(
        network_history=build_network_history(networks.keeps_history, reason),
        run_measures=build_run_measures(networks.keeps_run_values),
        network_files=build_network_files(get_network_file_formats()),
        workflow_runs=build_workflow_runs(_has_a_workflow_engine()),
        mcp_server=build_mcp_server_capability(
            serves_mcp, mcp_own_port, mcp_failure, mcp_allows_deletes
        ),
    )


def _has_a_workflow_engine() -> bool:
    return find_workflow_engine() is not None


def _read_raw_sections() -> dict[str, object]:
    global _sections
    with _lock:
        if _sections is None:
            _sections = _read_sections()
        return _sections


def _read_sections() -> dict[str, object]:
    raw = os.environ.get(ENV_VAR)
    return _read_default_file() if raw is None else _validate_sections(_parse(raw), ENV_VAR)


def build_default_document(overrides: dict[str, dict[str, object]]) -> dict[str, object]:
    """The default config file with each section of ``overrides`` laid over its own."""
    document = _read_default_file()
    for key, values in overrides.items():
        section = document.get(key, {})
        if not isinstance(section, dict):
            path = Path(DEFAULT_CONFIG_DIRECTORY).expanduser() / DEFAULT_CONFIG_FILENAME
            raise InvalidConfigError(f"{path}: {key!r} must be a mapping")
        document[key] = {**section, **values}
    return document


def _read_default_file() -> dict[str, object]:
    path = Path(DEFAULT_CONFIG_DIRECTORY).expanduser() / DEFAULT_CONFIG_FILENAME
    if not path.is_file():
        return {}
    source = repr(str(path))
    return _validate_sections(_read_json_file(path, source), source)


def _parse(raw: str) -> object:
    """``raw`` is either JSON or a path to a JSON file."""
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return _read_json_file(Path(raw).expanduser(), f"{ENV_VAR} points at {raw!r}, which")


def _read_json_file(path: Path, source: str) -> object:
    """``source`` begins each error, and names the default file by its path: a user who
    never set the variable would look for it in vain."""
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        raise InvalidConfigError(f"{source} is not valid JSON or a readable file") from exc
    try:
        return json.loads(text) if text.strip() else {}
    except json.JSONDecodeError as exc:
        raise InvalidConfigError(f"{source} does not contain valid JSON") from exc


def _validate_sections(parsed: object, source: str) -> dict[str, object]:
    if not isinstance(parsed, dict):
        raise InvalidConfigError(f"{source} must resolve to a mapping of config keys")
    # An unclaimed key is ignored by design, so a stale section would silently fall
    # back to defaults and move where the service reads and writes.
    if REPLACED_KEY in parsed:
        raise InvalidConfigError(f"config key {REPLACED_KEY!r} was replaced by {REPLACEMENT_KEY!r}")
    return parsed
