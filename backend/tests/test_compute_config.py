"""How much memory a solve may use.

This is not the warehouse's setting. A solve that runs on another machine is a second
process with a second limit, so raising one must not raise the other.
"""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

import pytest
from tz_ps_datawarehouse import StorageConfig
from tz_ps_datawarehouse.duckdb_limits import DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES

from tz_ps_composer.compute_config import (
    DEFAULT_COMPUTE_MEMORY_LIMIT_BYTES,
    SPILL_DIRECTORY,
    ComputeConfig,
)
from tz_ps_composer.dependencies import ENV_VAR, get_config
from tz_ps_composer.errors import InvalidConfigError

WriteConfig = Callable[[Path, dict[str, object]], Path]


def _use_config(
    monkeypatch: pytest.MonkeyPatch,
    write_config: WriteConfig,
    directory: Path,
    sections: dict[str, object],
) -> None:
    monkeypatch.setenv(ENV_VAR, str(write_config(directory, sections)))


def test_an_absent_section_gives_the_default_budget() -> None:
    assert ComputeConfig().memory_limit_bytes == DEFAULT_COMPUTE_MEMORY_LIMIT_BYTES


def test_the_section_is_read_under_the_compute_key(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
) -> None:
    _use_config(monkeypatch, write_config, tmp_path, {"compute": {"memory_limit_bytes": 2048}})

    assert get_config(ComputeConfig).memory_limit_bytes == 2048


def test_an_unknown_field_in_the_section_is_refused(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
) -> None:
    _use_config(monkeypatch, write_config, tmp_path, {"compute": {"spill_directory": "/tmp"}})

    with pytest.raises(InvalidConfigError):
        get_config(ComputeConfig)


def test_the_limits_spill_under_the_storage_root(tmp_path: Path) -> None:
    limits = ComputeConfig().build_limits(tmp_path)

    assert limits.spill_directory == tmp_path / SPILL_DIRECTORY


def test_the_limits_carry_the_configured_budget(tmp_path: Path) -> None:
    limits = ComputeConfig(memory_limit_bytes=4096).build_limits(tmp_path)

    assert limits.memory_limit_bytes == 4096


def test_the_solve_spills_somewhere_the_warehouse_does_not(tmp_path: Path) -> None:
    """Two processes, so two directories: one must not clear the other's files."""
    warehouse = StorageConfig(root_path=str(tmp_path)).duckdb_limits

    solve = ComputeConfig().build_limits(tmp_path)

    assert solve.spill_directory != warehouse.temp_directory


class TestTwoSettingsAndNotOne:
    def test_raising_the_warehouse_budget_leaves_the_solve_budget_alone(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
    ) -> None:
        _use_config(
            monkeypatch,
            write_config,
            tmp_path,
            {"storage": {"duckdb_memory_limit_bytes": 99}},
        )

        assert get_config(ComputeConfig).memory_limit_bytes == DEFAULT_COMPUTE_MEMORY_LIMIT_BYTES

    def test_raising_the_solve_budget_leaves_the_warehouse_budget_alone(
        self, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
    ) -> None:
        _use_config(monkeypatch, write_config, tmp_path, {"compute": {"memory_limit_bytes": 99}})

        assert (
            get_config(StorageConfig).duckdb_memory_limit_bytes == DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES
        )


def test_the_solve_limit_is_read_under_the_compute_key(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
) -> None:
    _use_config(
        monkeypatch, write_config, tmp_path, {"compute": {"solve_memory_limit_bytes": 8 * 1024**3}}
    )

    assert get_config(ComputeConfig).solve_memory_limit_bytes == 8 * 1024**3


def test_a_solve_limit_left_out_is_four_times_the_query_limit(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
) -> None:
    # A query limit above the old fixed 4 GiB default, which that default refused.
    _use_config(
        monkeypatch, write_config, tmp_path, {"compute": {"memory_limit_bytes": 8 * 1024**3}}
    )

    assert get_config(ComputeConfig).solve_memory_limit_bytes == 32 * 1024**3


def test_the_solve_limit_is_4_gib_by_default() -> None:
    assert ComputeConfig().solve_memory_limit_bytes == 4 * 1024**3


@pytest.mark.parametrize("solve_limit", [1024, 2048])
def test_a_solve_limit_at_or_below_the_query_limit_is_refused(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig, solve_limit: int
) -> None:
    compute = {"memory_limit_bytes": 2048, "solve_memory_limit_bytes": solve_limit}
    _use_config(monkeypatch, write_config, tmp_path, {"compute": compute})

    with pytest.raises(InvalidConfigError, match="solve_memory_limit_bytes"):
        get_config(ComputeConfig)


def test_a_solve_limit_just_above_the_query_limit_is_accepted() -> None:
    config = ComputeConfig(memory_limit_bytes=2048, solve_memory_limit_bytes=2049)

    assert config.solve_memory_limit_bytes == 2049


def test_a_runtime_may_take_300_s_to_start_solving_by_default() -> None:
    """A Sienna runtime with no sysimage took 145 s to reach "solving" on a cold first run."""
    assert ComputeConfig().build_runtime_allowances().start_up_seconds == 300.0
