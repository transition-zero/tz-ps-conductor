from __future__ import annotations

import ast
import json
import logging
import shutil
import time
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from importlib import import_module
from inspect import signature
from pathlib import Path
from typing import cast
from unittest.mock import Mock

import pytest
import tz_ps_datawarehouse
from dbos import DBOS
from tz_ps_datawarehouse import (
    Persistence,
    RunRequest,
    StorageConfig,
    Warehouse,
    WarehouseDependencies,
    WarehouseKind,
)
from tz_ps_datawarehouse import build_persistence as build_real_persistence
from tz_ps_datawarehouse.adapters.outbound.git_document_store.settings import (
    NonVersionedSettings,
)
from tz_ps_datawarehouse.config import DEFAULT_ROOT_PATH
from tz_ps_datawarehouse.errors import GitNotInstalledError
from tz_ps_durable_runner import DurableRuntime, start_durable_runtime
from tz_ps_models import (
    Config,
    NetworkRef,
    NewVersionTarget,
    ObjectKey,
    ProjectModel,
    StoredVersionInput,
    VersionId,
)
from tz_ps_ports import JobSize, ScheduledJob, ScheduledJobs
from tz_ps_runner import Runner
from tz_ps_testing.paths import BACKEND

from tests.support.stand_in_mac import MAC_STUB_GIT, pretend_to_be_a_mac
from tz_ps_conductor import dependencies
from tz_ps_conductor.compute_config import SOLVE_PROCESS_DIRECTORY, SPILL_DIRECTORY
from tz_ps_conductor.dependencies import (
    DEFAULT_CONFIG_DIRECTORY,
    ENV_VAR,
    build_logging_config,
    build_object_store,
    build_persistence,
    build_runner,
    build_solve_process_settings,
    build_solver_dependencies,
    clear_dependencies,
    get_config,
    get_measures_retry_token,
    get_object_store,
    get_persistence,
    get_read_limits,
    get_runner,
    get_warehouse,
    start_root_lock,
    start_runner,
    stop_persistence,
    stop_runner,
)
from tz_ps_conductor.dimension_limits import DimensionLimits
from tz_ps_conductor.errors import InvalidConfigError
from tz_ps_conductor.figures_backfill import FIGURES_JOB
from tz_ps_conductor.logging_config import FileLoggingConfig, configure_logging
from tz_ps_conductor.measures_backfill import MEASURES_JOB
from tz_ps_conductor.project import Project
from tz_ps_conductor.read_limits import BYTES_PER_HELD_NUMBER, ReadLimits
from tz_ps_conductor.tidy_up_jobs import QUERY_ANSWERS_JOB, SERIES_AGGREGATES_JOB

_THREAD_COUNT = 8

WriteConfig = Callable[[Path, dict[str, object]], Path]


def _use_config(
    monkeypatch: pytest.MonkeyPatch,
    write_config: WriteConfig,
    directory: Path,
    sections: dict[str, object],
) -> None:
    """The reset is what makes the new file take effect."""
    monkeypatch.setenv(ENV_VAR, str(write_config(directory, sections)))
    clear_dependencies()


def _redirect_home(monkeypatch: pytest.MonkeyPatch, home: Path) -> None:
    # Windows expanduser reads USERPROFILE, not HOME.
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))


def _use_inline(monkeypatch: pytest.MonkeyPatch, sections: dict[str, object]) -> None:
    monkeypatch.setenv(ENV_VAR, json.dumps(sections))
    clear_dependencies()


def test_the_default_root_and_config_directory_are_the_same_folder() -> None:
    assert (DEFAULT_ROOT_PATH, DEFAULT_CONFIG_DIRECTORY) == (
        "~/tz-ps-conductor",
        "~/tz-ps-conductor",
    )


class TestGetConfig:
    def test_a_config_defaults_when_the_file_is_absent(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        # Home is redirected so the default ~/tz-ps-conductor/config.json cannot exist.
        monkeypatch.delenv(ENV_VAR, raising=False)
        _redirect_home(monkeypatch, tmp_path)
        clear_dependencies()

        config = get_config(StorageConfig)

        assert (config.kind, config.root_path) == ("local", DEFAULT_ROOT_PATH)

    def test_reads_the_values_under_its_key(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
    ) -> None:
        _use_config(
            monkeypatch,
            write_config,
            tmp_path,
            {"storage": {"root_path": str(tmp_path / "data")}},
        )

        assert get_config(StorageConfig).resolved_root_path == tmp_path / "data"

    def test_the_config_is_read_from_tz_ps_conductor_config(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        # Arrange
        monkeypatch.setenv(
            "TZ_PS_CONDUCTOR_CONFIG", json.dumps({"storage": {"root_path": str(tmp_path)}})
        )
        clear_dependencies()

        # Act
        config = get_config(StorageConfig)

        # Assert
        assert config.resolved_root_path == tmp_path

    def test_the_name_from_before_the_rename_has_no_effect(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        # Arrange
        monkeypatch.delenv("TZ_PS_CONDUCTOR_CONFIG", raising=False)
        monkeypatch.setenv(
            "TZ_PS_COMPOSER_CONFIG", json.dumps({"storage": {"root_path": str(tmp_path)}})
        )
        _redirect_home(monkeypatch, tmp_path / "home")
        clear_dependencies()

        # Act
        config = get_config(StorageConfig)

        # Assert
        assert config.root_path == DEFAULT_ROOT_PATH

    def test_a_key_nobody_wrote_falls_back_to_defaults(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
    ) -> None:
        _use_config(monkeypatch, write_config, tmp_path, {"http_server": {"port": 9000}})

        assert get_config(StorageConfig).root_path == DEFAULT_ROOT_PATH

    def test_a_key_no_package_claims_is_ignored(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
    ) -> None:
        # Deliberate: no package sees the whole file, so nothing can police its keys.
        _use_config(monkeypatch, write_config, tmp_path, {"solver": {"kind": "highs"}})

        assert get_config(StorageConfig).kind == "local"

    def test_reads_the_default_path_when_the_env_var_is_unset(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
    ) -> None:
        home = tmp_path / "home"
        default_directory = home / "tz-ps-conductor"
        default_directory.mkdir(parents=True)
        write_config(default_directory, {"storage": {"root_path": str(tmp_path / "from-home")}})
        monkeypatch.delenv(ENV_VAR, raising=False)
        _redirect_home(monkeypatch, home)
        clear_dependencies()

        assert get_config(StorageConfig).resolved_root_path == tmp_path / "from-home"

    def test_expands_a_tilde_in_root_path(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
    ) -> None:
        _use_config(monkeypatch, write_config, tmp_path, {"storage": {"root_path": "~/tz_ps_test"}})

        assert get_config(StorageConfig).resolved_root_path == Path.home() / "tz_ps_test"

    def test_the_file_is_read_once_per_process(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
    ) -> None:
        _use_config(monkeypatch, write_config, tmp_path, {"storage": {"root_path": "/first"}})
        assert get_config(StorageConfig).root_path == "/first"

        write_config(tmp_path, {"storage": {"root_path": "/second"}})

        assert get_config(StorageConfig).root_path == "/first"
        clear_dependencies()
        assert get_config(StorageConfig).root_path == "/second"


class TestWarehouseKind:
    def test_honours_an_explicit_non_versioned_kind(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
    ) -> None:
        _use_config(
            monkeypatch, write_config, tmp_path, {"storage": {"warehouse_kind": "NON_VERSIONED"}}
        )

        assert get_config(StorageConfig).warehouse_kind == WarehouseKind.NON_VERSIONED

    def test_rejects_an_unknown_warehouse_kind(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
    ) -> None:
        _use_config(monkeypatch, write_config, tmp_path, {"storage": {"warehouse_kind": "SVN"}})

        with pytest.raises(InvalidConfigError):
            get_config(StorageConfig)


def _spy_on_the_warehouse_kind(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    chosen: list[str] = []

    def _record(dependencies: WarehouseDependencies) -> object:
        chosen.append(dependencies.storage.warehouse_kind)
        return object()

    monkeypatch.setattr(tz_ps_datawarehouse, "build_persistence", _record)
    return chosen


def _read_log(root: Path) -> str:
    return (root / "logs" / "tz-ps-conductor.log").read_text(encoding="utf-8")


class TestWarehouseKindFallback:
    def test_falls_back_to_non_versioned_when_git_is_missing(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        _use_inline(monkeypatch, {"storage": {"root_path": str(tmp_path)}})
        monkeypatch.setattr(shutil, "which", lambda _: None)
        chosen = _spy_on_the_warehouse_kind(monkeypatch)

        build_persistence()

        assert chosen == [WarehouseKind.NON_VERSIONED]
        warning = next(line for line in _read_log(tmp_path).splitlines() if " WARNING " in line)
        assert "NON_VERSIONED" in warning
        assert "git" in warning

    def test_keeps_git_when_git_is_installed(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        _use_inline(monkeypatch, {"storage": {"root_path": str(tmp_path)}})
        monkeypatch.setattr(shutil, "which", lambda _: "/usr/local/bin/git")
        chosen = _spy_on_the_warehouse_kind(monkeypatch)

        build_persistence()

        assert chosen == [WarehouseKind.GIT]
        assert " WARNING " not in _read_log(tmp_path)

    @pytest.mark.parametrize(
        ("git", "kind"),
        [("/usr/local/bin/git", WarehouseKind.GIT), (None, WarehouseKind.NON_VERSIONED)],
    )
    def test_announces_the_kind_in_use(
        self,
        monkeypatch: pytest.MonkeyPatch,
        tmp_path: Path,
        git: str | None,
        kind: WarehouseKind,
    ) -> None:
        _use_inline(monkeypatch, {"storage": {"root_path": str(tmp_path)}})
        monkeypatch.setattr(shutil, "which", lambda _: git)
        _spy_on_the_warehouse_kind(monkeypatch)

        build_persistence()

        info = [line for line in _read_log(tmp_path).splitlines() if " INFO " in line]
        assert any(kind.value in line for line in info)

    def test_a_git_path_keeps_git_when_git_is_not_on_the_path(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        # Arrange
        settings = {"git_path": "/opt/composer/git/bin/git"}
        storage = {"root_path": str(tmp_path), "warehouse_settings": settings}
        _use_inline(monkeypatch, {"storage": storage})
        monkeypatch.setattr(shutil, "which", lambda _: None)
        chosen = _spy_on_the_warehouse_kind(monkeypatch)

        # Act
        build_persistence()

        # Assert
        assert chosen == [WarehouseKind.GIT]

    @pytest.mark.parametrize("settings", [{}, {"git_path": None}])
    def test_settings_that_set_nothing_fall_back_when_git_is_missing(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, settings: dict[str, object]
    ) -> None:
        # Arrange
        storage = {"root_path": str(tmp_path), "warehouse_settings": settings}
        _use_inline(monkeypatch, {"storage": storage})
        monkeypatch.setattr(shutil, "which", lambda _: None)
        chosen = _spy_on_the_warehouse_kind(monkeypatch)

        # Act
        build_persistence()

        # Assert
        assert chosen == [WarehouseKind.NON_VERSIONED]

    def test_the_fallback_config_holds_the_non_versioned_defaults(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        # Arrange
        _use_inline(monkeypatch, {"storage": {"root_path": str(tmp_path)}})
        monkeypatch.setattr(shutil, "which", lambda _: None)

        # Act
        storage = dependencies._build_warehouse_storage_config()

        # Assert
        assert storage.warehouse_kind == WarehouseKind.NON_VERSIONED
        assert storage.warehouse_settings.model_dump() == {}
        assert isinstance(storage.warehouse_settings, NonVersionedSettings)

    def test_an_explicit_git_without_git_still_raises(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        _use_inline(monkeypatch, {"storage": {"root_path": str(tmp_path), "warehouse_kind": "GIT"}})
        monkeypatch.setattr(shutil, "which", lambda _: None)

        with pytest.raises(GitNotInstalledError):
            build_persistence()

    def test_falls_back_on_a_mac_whose_git_is_the_stub_without_command_line_tools(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        # Arrange
        _use_inline(monkeypatch, {"storage": {"root_path": str(tmp_path)}})
        log = pretend_to_be_a_mac(
            monkeypatch, tmp_path, git=MAC_STUB_GIT, has_command_line_tools=False
        )
        chosen = _spy_on_the_warehouse_kind(monkeypatch)

        # Act
        build_persistence()

        # Assert
        assert chosen == [WarehouseKind.NON_VERSIONED]
        assert log.read_text(encoding="utf-8").split() == ["-p"]

    def test_keeps_git_on_a_mac_with_the_command_line_tools(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        # Arrange
        _use_inline(monkeypatch, {"storage": {"root_path": str(tmp_path)}})
        pretend_to_be_a_mac(monkeypatch, tmp_path, git=MAC_STUB_GIT, has_command_line_tools=True)
        chosen = _spy_on_the_warehouse_kind(monkeypatch)

        # Act
        build_persistence()

        # Assert
        assert chosen == [WarehouseKind.GIT]

    def test_keeps_a_homebrew_git_on_a_mac_without_command_line_tools(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        # Arrange
        _use_inline(monkeypatch, {"storage": {"root_path": str(tmp_path)}})
        pretend_to_be_a_mac(
            monkeypatch, tmp_path, git="/opt/homebrew/bin/git", has_command_line_tools=False
        )
        chosen = _spy_on_the_warehouse_kind(monkeypatch)

        # Act
        build_persistence()

        # Assert
        assert chosen == [WarehouseKind.GIT]

    def test_an_explicit_git_on_a_mac_with_only_the_stub_raises(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        # Arrange
        _use_inline(monkeypatch, {"storage": {"root_path": str(tmp_path), "warehouse_kind": "GIT"}})
        pretend_to_be_a_mac(monkeypatch, tmp_path, git=MAC_STUB_GIT, has_command_line_tools=False)

        # Act / Assert
        with pytest.raises(GitNotInstalledError):
            build_persistence()


class TestBuildLoggingConfig:
    def test_logs_to_a_file_under_the_storage_root_by_default(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        _use_inline(monkeypatch, {"storage": {"root_path": str(tmp_path)}})

        config = build_logging_config()

        expected = str(tmp_path / "logs" / "tz-ps-conductor.log")
        assert config.file == FileLoggingConfig(path=expected, level="INFO")

    def test_a_null_file_turns_file_logging_off(self, monkeypatch: pytest.MonkeyPatch) -> None:
        _use_inline(monkeypatch, {"logging": {"file": None}})

        assert build_logging_config().file is None

    def test_a_file_that_names_only_its_level_logs_at_that_level_under_the_storage_root(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        # Arrange
        _use_inline(
            monkeypatch,
            {"storage": {"root_path": str(tmp_path)}, "logging": {"file": {"level": "DEBUG"}}},
        )

        # Act
        configure_logging(build_logging_config())
        logging.getLogger("tz_ps_conductor.dependencies").debug("a debug line")
        for handler in logging.getLogger("tz_ps_conductor").handlers:
            handler.flush()

        # Assert
        written = (tmp_path / "logs" / "tz-ps-conductor.log").read_text(encoding="utf-8")
        assert " DEBUG tz_ps_conductor.dependencies a debug line" in written

    def test_a_named_file_is_kept(self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
        named = {"path": str(tmp_path / "elsewhere.log"), "level": "DEBUG"}
        _use_inline(monkeypatch, {"logging": {"file": named}})

        assert build_logging_config().file == FileLoggingConfig.model_validate(named)


class TestInvalidConfig:
    def test_rejects_mains_flat_shape_rather_than_silently_defaulting(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Config is keyed per package, so main's {"storage": "local", "root_path": ...}
        # puts a string where StorageConfig expects its own mapping.
        _use_inline(monkeypatch, {"storage": "local", "root_path": "/data"})

        with pytest.raises(InvalidConfigError):
            get_config(StorageConfig)

    def test_rejects_a_path_that_cannot_be_read(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setenv(ENV_VAR, "/nope/not-a-real-config.json")
        clear_dependencies()

        with pytest.raises(InvalidConfigError):
            get_config(StorageConfig)

    def test_rejects_a_readable_file_that_does_not_hold_json(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
    ) -> None:
        broken = tmp_path / "config.json"
        broken.write_text("{not valid json", encoding="utf-8")
        monkeypatch.setenv(ENV_VAR, str(broken))
        clear_dependencies()

        with pytest.raises(InvalidConfigError):
            get_config(StorageConfig)

    def test_rejects_a_file_that_is_not_a_mapping(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
    ) -> None:
        monkeypatch.setenv(ENV_VAR, json.dumps(["just", "a", "list"]))
        clear_dependencies()

        with pytest.raises(InvalidConfigError):
            get_config(StorageConfig)

    def test_rejects_an_unknown_field(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
    ) -> None:
        _use_config(monkeypatch, write_config, tmp_path, {"storage": {"nope": 1}})

        with pytest.raises(InvalidConfigError):
            get_config(StorageConfig)

    def test_rejects_an_unknown_storage_kind(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
    ) -> None:
        _use_config(monkeypatch, write_config, tmp_path, {"storage": {"kind": "SQL"}})

        with pytest.raises(InvalidConfigError):
            get_config(StorageConfig)

    def test_an_invalid_config_error_is_still_a_value_error(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
    ) -> None:
        _use_config(monkeypatch, write_config, tmp_path, {"storage": {"kind": "SQL"}})

        with pytest.raises(ValueError):
            get_config(StorageConfig)


def test_a_config_declares_the_key_it_is_read_from() -> None:
    assert issubclass(StorageConfig, Config)
    assert StorageConfig.key == "storage"


class TestGetRunner:
    def test_build_runner_makes_a_fresh_runner_each_call(self) -> None:
        assert build_runner() is not build_runner()

    def test_get_runner_is_memoised(self) -> None:
        assert get_runner() is get_runner()

    def test_stop_runner_drops_the_memoised_runner(self) -> None:
        before = get_runner()

        stop_runner()

        assert get_runner() is not before

    def test_stop_runner_is_harmless_before_anything_is_built(self) -> None:
        stop_runner()

    def test_a_started_runner_queues_no_workflow(self) -> None:
        """The tidy-up jobs run on their schedule, so a start-up submits none of them."""
        runner = start_runner()

        assert get_runner() is runner
        assert DBOS.list_workflows(load_input=False, load_output=False) == []

    def test_start_up_deletes_left_solver_logs_before_the_durable_runtime_launches(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        root = get_config(StorageConfig).resolved_root_path
        left = root / SPILL_DIRECTORY / "solver-logs" / "left.log"
        left.parent.mkdir(parents=True)
        left.write_text("a killed solve's output")
        left_at_launch: list[bool] = []

        def record_then_launch(runtime: DurableRuntime) -> None:
            left_at_launch.append(left.exists())
            start_durable_runtime(runtime)

        monkeypatch.setattr("tz_ps_conductor.durability.start_durable_runtime", record_then_launch)

        # Act
        build_runner()

        # Assert
        assert left_at_launch == [False]

    def test_start_up_deletes_left_solve_directories_before_the_durable_runtime_launches(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        root = get_config(StorageConfig).resolved_root_path
        left = root / SOLVE_PROCESS_DIRECTORY / "0123abcd" / "spilled.tmp"
        left.parent.mkdir(parents=True)
        left.write_text("{}")
        left_at_launch: list[bool] = []

        def record_then_launch(runtime: DurableRuntime) -> None:
            left_at_launch.append(left.parent.exists())
            start_durable_runtime(runtime)

        monkeypatch.setattr("tz_ps_conductor.durability.start_durable_runtime", record_then_launch)

        # Act
        build_runner()

        # Assert
        assert left_at_launch == [False]

    def test_start_up_refuses_a_solve_limit_at_or_below_the_query_limit(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        compute = {"memory_limit_bytes": 2048, "solve_memory_limit_bytes": 2048}
        _use_inline(monkeypatch, {"compute": compute})

        with pytest.raises(InvalidConfigError, match="solve_memory_limit_bytes"):
            build_runner()

    def test_reset_rebuilds_the_runner_but_keeps_stored_jobs(self) -> None:
        before = get_runner()
        job_id = before.runs.submit(
            RunRequest(
                method="optimize",
                input=StoredVersionInput(
                    network=NetworkRef(project="acme", name="baseline", version_id=VersionId("v1"))
                ),
                target=NewVersionTarget(),
            )
        ).job_id

        clear_dependencies()

        after = get_runner()
        assert after is not before
        assert after.runs.get_job(job_id).job_id == job_id


def _slow_build_runner(*, submits_the_jobs_due_at_start: bool = True) -> Runner:
    """Widen the build window so an unguarded get_runner() would race."""
    time.sleep(0.01)
    return build_runner(submits_the_jobs_due_at_start=submits_the_jobs_due_at_start)


def test_get_runner_builds_one_runner_under_concurrent_first_calls(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(dependencies, "_runner", None)
    monkeypatch.setattr(dependencies, "build_runner", _slow_build_runner)

    with ThreadPoolExecutor(max_workers=_THREAD_COUNT) as pool:
        runners = list(pool.map(lambda _: get_runner(), range(_THREAD_COUNT)))

    assert len({id(runner) for runner in runners}) == 1


class _StubScheduledJobs:
    def list_scheduled_jobs(self) -> list[ScheduledJob]:
        return [ScheduledJob("stub-job", "0 */5 * * * *")]

    def run_scheduled_job(self, name: str) -> bool:
        return False


@pytest.fixture()
def persistence_with_a_job(monkeypatch: pytest.MonkeyPatch) -> None:
    def build(dependencies: WarehouseDependencies) -> Persistence:
        built = build_real_persistence(dependencies)
        return replace(built, scheduled_jobs=_StubScheduledJobs())

    monkeypatch.setattr(tz_ps_datawarehouse, "build_persistence", build)


@pytest.mark.usefixtures("persistence_with_a_job")
class TestScheduledJobs:
    def test_the_process_that_holds_the_root_lock_saves_the_schedule(self) -> None:
        # Act
        start_root_lock()
        get_runner()

        # Assert
        assert {schedule["schedule_name"] for schedule in DBOS.list_schedules()} == {
            "stub-job",
            MEASURES_JOB.name,
            FIGURES_JOB.name,
            QUERY_ANSWERS_JOB,
            SERIES_AGGREGATES_JOB,
        }

    def test_a_process_that_does_not_hold_the_root_lock_saves_none(self) -> None:
        # Act
        get_runner()

        # Assert
        assert DBOS.list_schedules() == []


_PROVIDER_METHOD = "list_scheduled_jobs"

_EVERY_FIFTH_MINUTE = "0 */5 * * * *"

_CONDUCTOR_JOBS = {
    MEASURES_JOB.name,
    FIGURES_JOB.name,
    QUERY_ANSWERS_JOB,
    SERIES_AGGREGATES_JOB,
}


class TestFindScheduledJobs:
    def test_no_two_providers_hold_one_job_name(self) -> None:
        # Arrange
        start_root_lock()

        # Act
        names = [job.name for job in _list_composed_scheduled_jobs()]

        # Assert
        assert set(names) >= _CONDUCTOR_JOBS
        assert len(names) == len(set(names))

    def test_the_root_lists_the_warehouse_jobs_and_the_conductor_jobs_together(self) -> None:
        # Arrange
        start_root_lock()

        # Act
        names = {job.name for job in _list_composed_scheduled_jobs()}

        # Assert
        assert QUERY_ANSWERS_JOB in names
        assert SERIES_AGGREGATES_JOB in names
        assert "repair-network-index" in names

    def test_every_conductor_job_fires_every_fifth_minute(self) -> None:
        """Six fields, seconds first. Another valid cron would pass every other test."""
        # Arrange
        start_root_lock()
        conductor_jobs = _CONDUCTOR_JOBS

        # Act
        crons = {
            job.name: job.cron
            for job in _list_composed_scheduled_jobs()
            if job.name in conductor_jobs
        }

        # Assert
        assert crons == dict.fromkeys(conductor_jobs, _EVERY_FIFTH_MINUTE)

    def test_only_the_jobs_the_read_budget_bounds_leave_the_solve_sized_queue(self) -> None:
        """A job on the in-process queue runs beside a measures part, so its memory adds to
        that part's. The two tidy-up jobs run under the read budget, which bounds what they
        add; every other job keeps the one solve-sized slot."""
        # Arrange
        start_root_lock()

        # Act
        sizes = {job.name: job.size for job in _list_composed_scheduled_jobs()}

        # Assert
        assert sizes[QUERY_ANSWERS_JOB] is JobSize.IN_PROCESS
        assert sizes[SERIES_AGGREGATES_JOB] is JobSize.IN_PROCESS
        assert sizes[MEASURES_JOB.name] is JobSize.SOLVE_SIZED
        assert sizes[FIGURES_JOB.name] is JobSize.SOLVE_SIZED

    @pytest.mark.inspects_code
    def test_no_job_name_of_another_warehouse_backend_clashes_with_a_conductor_job(
        self,
    ) -> None:
        """Every provider the backend holds, because the composed providers cover the
        backend this test runs on alone."""
        # Act
        names = [
            job.name
            for provider in _iterate_scheduled_job_providers()
            for job in _build_with_stand_ins(provider).list_scheduled_jobs()
        ]

        # Assert
        assert set(names) >= _CONDUCTOR_JOBS
        assert len(names) == len(set(names))


class _AnyCollaborator:
    """Answers every attribute with itself, so a provider's constructor stores what it
    reads without a database or a warehouse behind it."""

    def __getattr__(self, name: str) -> _AnyCollaborator:
        return self


def _build_with_stand_ins(provider: type) -> ScheduledJobs:
    stand_ins = [_AnyCollaborator()] * len(signature(provider).parameters)
    return cast(ScheduledJobs, provider(*stand_ins))


def _iterate_scheduled_job_providers() -> Iterator[type]:
    """Every class in the backend that implements the port, found by its method name, so a
    provider added later needs no change here."""
    for root in (BACKEND / "src", *sorted((BACKEND / "libs").glob("*/src"))):
        for source in sorted(root.rglob("*.py")):
            tree = ast.parse(source.read_text(encoding="utf-8"))
            for name in _list_provider_class_names(tree):
                held = getattr(import_module(_build_module_name(root, source)), name)
                if not getattr(held, "_is_protocol", False):
                    yield held


def _list_provider_class_names(tree: ast.Module) -> list[str]:
    return [
        node.name
        for node in tree.body
        if isinstance(node, ast.ClassDef)
        and any(
            isinstance(held, ast.FunctionDef) and held.name == _PROVIDER_METHOD
            for held in node.body
        )
    ]


def _build_module_name(root: Path, source: Path) -> str:
    parts = source.relative_to(root).with_suffix("").parts
    return ".".join(parts[:-1] if parts[-1] == "__init__" else parts)


def _list_composed_scheduled_jobs() -> list[ScheduledJob]:
    composed = dependencies._build_durable_runner_dependencies(
        get_config(StorageConfig), get_object_store()
    )
    return [job for provider in composed.scheduled_jobs for job in provider.list_scheduled_jobs()]


class TestGetWarehouse:
    def test_is_memoised(self) -> None:
        assert get_warehouse() is get_warehouse()

    def test_a_reset_rebuilds_it_from_the_new_config(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
    ) -> None:
        get_warehouse().projects.create(ProjectModel(name="acme"))

        _use_config(
            monkeypatch,
            write_config,
            tmp_path,
            {"storage": {"root_path": str(tmp_path / "other")}},
        )

        assert [record.project.name for record in get_warehouse().projects.list()] == []


def _build_a_persistence_that_records_its_stop(
    monkeypatch: pytest.MonkeyPatch,
) -> list[Persistence]:
    """Answers the persistences each stop was called on, in order."""
    stopped: list[Persistence] = []

    def build(dependencies: WarehouseDependencies) -> Persistence:
        built = build_real_persistence(dependencies)
        recording = replace(built, stop=lambda: stopped.append(recording))
        return recording

    monkeypatch.setattr(tz_ps_datawarehouse, "build_persistence", build)
    return stopped


class TestStopPersistence:
    def test_stops_the_persistence_and_drops_it(self, monkeypatch: pytest.MonkeyPatch) -> None:
        # Arrange
        stopped = _build_a_persistence_that_records_its_stop(monkeypatch)
        first = get_persistence()

        # Act
        stop_persistence()

        # Assert
        assert stopped == [first]
        assert get_persistence() is not first

    def test_is_harmless_before_anything_is_built(self) -> None:
        # Act
        stop_persistence()

        # Assert
        assert get_persistence() is get_persistence()

    def test_clearing_the_dependencies_stops_the_persistence(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        stopped = _build_a_persistence_that_records_its_stop(monkeypatch)
        first = get_persistence()

        # Act
        clear_dependencies()

        # Assert
        assert stopped == [first]

    def test_the_warehouse_and_the_import_store_come_from_one_persistence(self) -> None:
        # Act
        persistence = get_persistence()

        # Assert
        assert get_warehouse() is persistence.warehouse
        assert dependencies.get_import_store() is persistence.import_store

    def test_the_warehouse_takes_the_one_object_store_of_the_service(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """A warehouse kind that keeps no file of its own holds a stored workflow
        version's module in the object store, and a run reads its own module from the same
        one (#208 §5)."""
        # Arrange
        taken: list[WarehouseDependencies] = []

        def _record(given: WarehouseDependencies) -> object:
            taken.append(given)
            return object()

        monkeypatch.setattr(tz_ps_datawarehouse, "build_persistence", _record)

        # Act
        build_persistence()

        # Assert
        assert [given.object_store for given in taken] == [dependencies.get_object_store()]


class TestStorageConfig:
    def test_databases_live_under_a_state_directory_of_the_root(
        self, monkeypatch: pytest.MonkeyPatch, write_config: WriteConfig, tmp_path: Path
    ) -> None:
        _use_config(monkeypatch, write_config, tmp_path, {"storage": {"root_path": "/data"}})
        config = get_config(StorageConfig)
        assert config.jobs_url == "sqlite:////data/state/jobs.sqlite"

    def test_the_replaced_warehouse_key_is_refused_by_name(
        self, monkeypatch: pytest.MonkeyPatch, write_config: WriteConfig, tmp_path: Path
    ) -> None:
        _use_config(monkeypatch, write_config, tmp_path, {"warehouse": {"root_path": "/data"}})
        with pytest.raises(InvalidConfigError, match="'warehouse'.*'storage'"):
            get_config(StorageConfig)


def test_configured_logging_captures_every_package_that_logs(tmp_path: Path) -> None:
    """A framework package's own warnings are the only signal that data was
    discarded, and the framework-load traceback the only signal a framework is
    missing. Both must reach the configured sink, not Python's lastResort stderr.
    """
    import logging

    from tz_ps_conductor.logging_config import (
        LoggingConfig,
        clear_logging_handlers,
        configure_logging,
    )

    log_file = tmp_path / "conductor.log"
    clear_logging_handlers()
    try:
        configure_logging(
            LoggingConfig.model_validate(
                {"console_level": "CRITICAL", "file": {"path": str(log_file), "level": "INFO"}}
            )
        )
        logging.getLogger("tz_ps_pypsa.dynamics").warning("dropped 5 row(s)")
        logging.getLogger("tz_ps_conductor.dependencies").warning("framework failed to load")
        logging.getLogger("tz_ps_datawarehouse.x").warning("warehouse warning")
        for handler in logging.getLogger("tz_ps_datawarehouse").handlers:
            handler.flush()
        for name in ("tz_ps_pypsa", "tz_ps_conductor"):
            for handler in logging.getLogger(name).handlers:
                handler.flush()
    finally:
        written = log_file.read_text(encoding="utf-8") if log_file.exists() else ""
        clear_logging_handlers()

    assert "dropped 5 row(s)" in written
    assert "framework failed to load" in written
    assert "warehouse warning" in written


def test_every_package_that_logs_is_configured() -> None:
    """A package left out still logs, to Python's lastResort handler: bare
    stderr, no timestamp or level, and unaffected by the configured levels. It
    reads as if that package logged nothing.
    """
    import subprocess

    from tz_ps_conductor.logging_config import _list_logger_names

    found = subprocess.run(
        [
            "git",
            "grep",
            "-l",
            "-e",
            "getLogger(__name__)",
            "--and",
            "--not",
            "-e",
            "NullHandler",
            "--",
            "src",
            "libs",
        ],
        cwd=BACKEND,
        capture_output=True,
        text=True,
        check=True,
    ).stdout.split()
    assert found, "expected some module to take a logger"

    packages = set()
    for path in found:
        parts = path.split("/")
        packages.add(parts[1])

    uncovered = sorted(packages - set(_list_logger_names()))
    assert not uncovered, (
        f"{', '.join(uncovered)} log through getLogger(__name__) but are not "
        f"configured, so their records go to bare stderr instead of the sink."
    )
    assert _list_packages_without_a_null_handler(BACKEND) == []


# In a process of its own: this one's reset puts a NullHandler back on every configured
# package after each test, whatever its __init__ does.
_LIST_PACKAGES_WITHOUT_A_NULL_HANDLER = """
import importlib, logging, sys
for name in sys.argv[1:]:
    importlib.import_module(name)
    handlers = logging.getLogger(name).handlers
    if not any(isinstance(handler, logging.NullHandler) for handler in handlers):
        print(name)
"""


def _list_packages_without_a_null_handler(backend: Path) -> list[str]:
    import subprocess
    import sys

    shipped = sorted(
        path.name
        for path in [backend / "src" / "tz_ps_conductor", *backend.glob("libs/*/src/tz_ps_*")]
        if path.name != "tz_ps_testing"
    )
    assert len(shipped) > 1
    return subprocess.run(
        [sys.executable, "-c", _LIST_PACKAGES_WITHOUT_A_NULL_HANDLER, *shipped],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.split()


def test_discovering_no_frameworks_at_all_says_so(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """Finding nothing at all is logged too, not just a framework that fails to
    load. It is the shape a packaging mistake takes - every default resolves to
    nothing and the value-kind check stops running - so it must not pass silently.
    """
    import importlib.metadata
    import logging

    from tz_ps_conductor import dependencies

    monkeypatch.setattr(importlib.metadata, "entry_points", lambda **_: [])
    monkeypatch.setattr(dependencies, "_frameworks_discovered", False)

    with caplog.at_level(logging.WARNING, logger="tz_ps_conductor.dependencies"):
        dependencies.discover_frameworks()

    assert "no framework" in caplog.text.lower()


def test_a_framework_that_fails_to_load_is_reported_and_skipped(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    # One broken plugin must not take the others down, and the traceback is the
    # only record of why a framework is missing.
    import importlib.metadata
    import logging
    from types import SimpleNamespace

    from tz_ps_conductor import dependencies

    def _raise() -> None:
        raise RuntimeError("boom")

    # A complete entry point: logging_config reads .value off the same group.
    broken = SimpleNamespace(name="broken", value="broken_pkg:Framework", load=_raise)
    monkeypatch.setattr(importlib.metadata, "entry_points", lambda **_: [broken])
    monkeypatch.setattr(dependencies, "_frameworks_discovered", False)

    with caplog.at_level(logging.ERROR, logger="tz_ps_conductor.dependencies"):
        dependencies.discover_frameworks()

    assert "broken" in caplog.text
    assert "boom" in caplog.text


@pytest.mark.parametrize("entry_point", ["get_warehouse", "get_runner"])
def test_logging_is_configured_before_frameworks_are_discovered(
    entry_point: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A framework that fails to load is reported by discover_frameworks, so
    # configuring the sink afterwards would send that record to bare stderr -
    # the exact fault the sink configuration exists to fix.
    from tz_ps_conductor import dependencies

    order: list[str] = []
    monkeypatch.setattr(
        dependencies, "configure_logging", lambda *_: order.append("configure_logging")
    )
    monkeypatch.setattr(dependencies, "discover_frameworks", lambda: order.append("discover"))
    monkeypatch.setattr(
        dependencies,
        "build_persistence",
        lambda: Persistence(
            Warehouse(Mock(), Mock(), Mock(), Mock()),
            Mock(),
            Mock(),
            Mock(),
            Mock(),
            Mock(),
            stop=lambda: None,
        ),
    )
    monkeypatch.setattr(dependencies, "build_runner", lambda **_: object())
    monkeypatch.setattr(dependencies, "_persistence", None)
    monkeypatch.setattr(dependencies, "_runner", None)

    getattr(dependencies, entry_point)()

    assert order == ["configure_logging", "discover"]


class TestTheObjectStore:
    """The one store the warehouse, the runner and every solver read and write through.
    This is the only package that may name an adapter for it (#208 §5)."""

    def test_an_object_written_through_it_is_a_file_under_the_storage_root(
        self, tmp_path: Path
    ) -> None:
        store = build_object_store(StorageConfig(root_path=str(tmp_path)))

        with store.open_for_write(ObjectKey("handover/job-1/1/input/topology.json")) as stream:
            stream.write(b"{}")

        written = tmp_path / "objects" / "handover" / "job-1" / "1" / "input" / "topology.json"
        assert written.read_bytes() == b"{}"

    def test_it_cannot_reach_the_jobs_database(self, tmp_path: Path) -> None:
        """The root is a directory of its own, so no key addresses the state beside it."""
        storage = StorageConfig(root_path=str(tmp_path))
        store = build_object_store(storage)

        with store.open_for_write(ObjectKey("state/jobs.sqlite")) as stream:
            stream.write(b"not the database")

        assert not (storage.state_path / "jobs.sqlite").exists()


class TestTheSolverDependencies:
    def test_a_solver_reads_and_writes_through_the_store_this_package_built(
        self, tmp_path: Path
    ) -> None:
        storage = StorageConfig(root_path=str(tmp_path))
        store = build_object_store(storage)

        assert build_solver_dependencies(storage, store).object_store is store

    def test_a_solver_is_given_the_configured_budget(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
    ) -> None:
        _use_config(monkeypatch, write_config, tmp_path, {"compute": {"memory_limit_bytes": 4096}})
        storage = StorageConfig(root_path=str(tmp_path))

        limits = build_solver_dependencies(storage, build_object_store(storage)).limits

        assert limits is not None
        assert limits.memory_limit_bytes == 4096

    def test_a_solver_is_never_given_an_absent_budget(self, tmp_path: Path) -> None:
        """``None`` means "use what the machine has", which DuckDB reads as most of it."""
        storage = StorageConfig(root_path=str(tmp_path))

        assert build_solver_dependencies(storage, build_object_store(storage)).limits is not None

    def test_a_solver_spills_under_the_storage_root(self, tmp_path: Path) -> None:
        storage = StorageConfig(root_path=str(tmp_path))

        limits = build_solver_dependencies(storage, build_object_store(storage)).limits

        assert limits is not None
        assert limits.spill_directory.parent == tmp_path

    def test_a_solver_passes_on_its_output_as_often_as_the_durable_section_says(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
    ) -> None:
        # Arrange
        _use_config(monkeypatch, write_config, tmp_path, {"durable": {"log_poll_seconds": 0.25}})
        storage = StorageConfig(root_path=str(tmp_path))

        # Act
        dependencies = build_solver_dependencies(storage, build_object_store(storage))

        # Assert
        assert dependencies.log_poll_seconds == 0.25


class TestTheSolveProcesses:
    def test_a_running_solve_asks_for_a_cancel_at_the_configured_poll(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
    ) -> None:
        durable = {"cancel_poll_seconds": 0.25, "log_poll_seconds": 0.5}
        _use_config(monkeypatch, write_config, tmp_path, {"durable": durable})

        settings = build_solve_process_settings(StorageConfig(root_path=str(tmp_path)))

        assert settings.poll_seconds == 0.25

    def test_a_solve_process_is_limited_to_the_configured_solve_limit(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
    ) -> None:
        compute = {"solve_memory_limit_bytes": 8 * 1024**3}
        _use_config(monkeypatch, write_config, tmp_path, {"compute": compute})

        settings = build_solve_process_settings(StorageConfig(root_path=str(tmp_path)))

        assert settings.memory_limit_bytes == 8 * 1024**3

    def test_a_measures_process_is_limited_to_the_configured_measures_limit(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
    ) -> None:
        compute = {"measures_memory_limit_bytes": 512 * 1024**2}
        _use_config(monkeypatch, write_config, tmp_path, {"compute": compute})

        settings = build_solve_process_settings(StorageConfig(root_path=str(tmp_path)))

        assert settings.measures_memory_limit_bytes == 512 * 1024**2

    def test_a_measures_process_is_limited_where_a_solve_process_is_not(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
    ) -> None:
        monkeypatch.setattr(dependencies, "read_visible_memory_bytes", lambda: 32 * 1024**3)
        sections = {
            "compute": {"solve_memory_unlimited": True},
            "durable": {"worker_concurrency": 1},
        }
        _use_config(monkeypatch, write_config, tmp_path, sections)

        settings = build_solve_process_settings(StorageConfig(root_path=str(tmp_path)))

        assert settings.memory_limit_bytes is None
        assert settings.measures_memory_limit_bytes == 2 * 1024**3

    def test_a_document_with_no_solve_limit_limits_no_solve_process_and_tells_the_solver_the_memory(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
    ) -> None:
        # Arrange
        monkeypatch.setattr(dependencies, "read_visible_memory_bytes", lambda: 32 * 1024**3)
        sections = {
            "compute": {"solve_memory_unlimited": True},
            "durable": {"worker_concurrency": 1},
        }
        _use_config(monkeypatch, write_config, tmp_path, sections)
        storage = StorageConfig(root_path=str(tmp_path))

        # Act
        settings = build_solve_process_settings(storage)
        limits = build_solver_dependencies(storage, build_object_store(storage)).limits

        # Assert
        assert settings.memory_limit_bytes is None
        assert limits is not None
        assert limits.solve_memory_limit_bytes is None
        assert limits.visible_memory_bytes == 32 * 1024**3

    def test_a_document_without_a_solve_limit_shares_the_visible_memory_with_the_backfill(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
    ) -> None:
        # Arrange
        monkeypatch.setattr(dependencies, "read_visible_memory_bytes", lambda: 32 * 1024**3)
        _use_config(monkeypatch, write_config, tmp_path, {"durable": {"worker_concurrency": 4}})
        storage = StorageConfig(root_path=str(tmp_path))

        # Act
        settings = build_solve_process_settings(storage)

        # Assert
        assert settings.memory_limit_bytes == 5_497_558_138

    def test_a_document_without_a_query_limit_gives_a_quarter_of_the_solve_limit(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
    ) -> None:
        # Arrange
        monkeypatch.setattr(dependencies, "read_visible_memory_bytes", lambda: 2 * 1024**3)
        _use_config(monkeypatch, write_config, tmp_path, {})
        storage = StorageConfig(root_path=str(tmp_path))

        # Act
        limits = build_solver_dependencies(storage, build_object_store(storage)).limits

        # Assert
        assert limits is not None
        assert limits.memory_limit_bytes == 429_496_729


def test_clear_dependencies_resets_its_state_when_telemetry_fails_to_stop(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def _refuse_to_stop() -> None:
        raise RuntimeError("telemetry refuses to stop")

    dependencies._sections = {"stale": {}}
    dependencies._frameworks_discovered = True
    monkeypatch.setattr(dependencies, "stop_telemetry", _refuse_to_stop)

    with pytest.raises(RuntimeError):
        dependencies.clear_dependencies()
    monkeypatch.undo()

    assert dependencies._sections is None
    assert dependencies._frameworks_discovered is False


def test_one_measures_retry_token_is_read_through_the_process(
    monkeypatch: pytest.MonkeyPatch, write_config: WriteConfig, tmp_path: Path
) -> None:
    """The measures job and every HTTP read of a measure's status take this one token, so
    they answer the same failed measures."""
    # Arrange
    _use_config(monkeypatch, write_config, tmp_path, {})

    # Act
    read = get_measures_retry_token()

    # Assert
    assert read == get_measures_retry_token()


def test_a_restart_reads_another_measures_retry_token(
    monkeypatch: pytest.MonkeyPatch, write_config: WriteConfig, tmp_path: Path
) -> None:
    """A new token is what makes a restart try every recorded measure failure once more."""
    # Arrange
    _use_config(monkeypatch, write_config, tmp_path, {})
    before = get_measures_retry_token()

    # Act
    clear_dependencies()

    # Assert
    assert get_measures_retry_token() != before


def test_the_read_limits_are_the_storage_config_s_read_budget_and_duckdb_limit(
    monkeypatch: pytest.MonkeyPatch, write_config: WriteConfig, tmp_path: Path
) -> None:
    # Arrange
    storage = {"duckdb_memory_limit_bytes": 1_000, "read_memory_budget_bytes": 3_500}
    _use_config(monkeypatch, write_config, tmp_path, {"storage": storage})

    # Act
    limits = get_read_limits()

    # Assert
    assert limits == ReadLimits(3_500, 1_000)


def test_the_default_read_budget_holds_six_gibibytes_and_reads_one_gibibyte_of_duckdb(
    monkeypatch: pytest.MonkeyPatch, write_config: WriteConfig, tmp_path: Path
) -> None:
    # Arrange
    _use_config(monkeypatch, write_config, tmp_path, {})

    # Act
    limits = get_read_limits()

    # Assert
    assert limits == ReadLimits(6 * 1024**3, 1024**3)
    assert limits.largest_read_numbers == 5 * 1024**3 // BYTES_PER_HELD_NUMBER


@pytest.mark.parametrize("budget", [1_000, 999], ids=["equal", "smaller"])
def test_a_read_budget_no_larger_than_the_duckdb_limit_is_refused(
    monkeypatch: pytest.MonkeyPatch, write_config: WriteConfig, tmp_path: Path, budget: int
) -> None:
    """Each read holds the DuckDB limit, so such a budget could run no read."""
    # Arrange
    storage = {"duckdb_memory_limit_bytes": 1_000, "read_memory_budget_bytes": budget}
    _use_config(monkeypatch, write_config, tmp_path, {"storage": storage})

    # Act / Assert
    with pytest.raises(InvalidConfigError, match="read_memory_budget_bytes"):
        get_read_limits()


def test_the_projects_a_root_builds_hold_the_config_s_read_limits(
    monkeypatch: pytest.MonkeyPatch, write_config: WriteConfig, tmp_path: Path
) -> None:
    # Arrange
    storage = {"duckdb_memory_limit_bytes": 1_000, "read_memory_budget_bytes": 3_500}
    _use_config(monkeypatch, write_config, tmp_path, {"storage": storage})

    # Act
    projects = Project.build_default_factory()

    # Assert
    assert projects.read_limits == ReadLimits(3_500, 1_000)


def test_the_projects_a_root_builds_hold_the_config_s_label_limit(
    monkeypatch: pytest.MonkeyPatch, write_config: WriteConfig, tmp_path: Path
) -> None:
    # Arrange
    _use_config(monkeypatch, write_config, tmp_path, {"storage": {"max_dimension_labels": 7}})

    # Act
    projects = Project.build_default_factory()

    # Assert
    assert projects.dimension_limits == DimensionLimits(7)


def test_a_config_that_names_no_label_limit_takes_100_labels_in_a_dimension(
    monkeypatch: pytest.MonkeyPatch, write_config: WriteConfig, tmp_path: Path
) -> None:
    # Arrange
    _use_config(monkeypatch, write_config, tmp_path, {})

    # Act
    projects = Project.build_default_factory()

    # Assert
    assert projects.dimension_limits == DimensionLimits(100)


def test_a_label_limit_below_1_is_refused(
    monkeypatch: pytest.MonkeyPatch, write_config: WriteConfig, tmp_path: Path
) -> None:
    # Arrange
    _use_config(monkeypatch, write_config, tmp_path, {"storage": {"max_dimension_labels": 0}})

    # Act / Assert
    with pytest.raises(InvalidConfigError, match="max_dimension_labels"):
        Project.build_default_factory()
