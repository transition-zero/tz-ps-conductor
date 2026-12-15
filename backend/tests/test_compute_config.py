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
from tz_ps_runner.memory_limit import read_held_memory_bytes

from tz_ps_conductor.compute_config import SPILL_DIRECTORY, ComputeConfig
from tz_ps_conductor.dependencies import ENV_VAR, get_config
from tz_ps_conductor.errors import InvalidConfigError

WriteConfig = Callable[[Path, dict[str, object]], Path]

GIB = 1024**3
MIB = 1024**2
_SOLVES_AT_ONCE = 2
_ONE_SOLVE_AT_A_TIME = 1
_A_32_GIB_MACHINE = 32 * GIB


def _use_config(
    monkeypatch: pytest.MonkeyPatch,
    write_config: WriteConfig,
    directory: Path,
    sections: dict[str, object],
) -> None:
    monkeypatch.setenv(ENV_VAR, str(write_config(directory, sections)))


@pytest.mark.parametrize(
    ("visible_memory", "solve_limit", "query_limit"),
    [
        pytest.param(8 * GIB, 4 * GIB, GIB, id="8 GiB machine"),
        pytest.param(16 * GIB, 4_581_298_449, GIB, id="16 GiB machine"),
        pytest.param(32 * GIB, 9_162_596_898, GIB, id="32 GiB machine"),
        pytest.param(4 * GIB, 3_435_973_836, 858_993_459, id="4 GiB machine"),
        pytest.param(2 * GIB, 1_717_986_918, 429_496_729, id="2 GiB container"),
    ],
)
def test_the_default_limits_share_80_percent_of_the_memory_with_a_floor_of_4_gib(
    visible_memory: int, solve_limit: int, query_limit: int
) -> None:
    limits = ComputeConfig().calculate_memory_limits(_SOLVES_AT_ONCE, visible_memory)

    assert limits.solve_memory_limit_bytes == solve_limit
    assert limits.memory_limit_bytes == query_limit


def test_a_derived_limit_leaves_room_for_the_measures_backfill_s_process() -> None:
    limits = ComputeConfig().calculate_memory_limits(_ONE_SOLVE_AT_A_TIME, _A_32_GIB_MACHINE)

    assert limits.solve_memory_limit_bytes == int(0.8 * _A_32_GIB_MACHINE) // 2


def test_the_fraction_sets_the_share_of_the_memory() -> None:
    config = ComputeConfig(solve_memory_fraction=0.5)

    limits = config.calculate_memory_limits(1, 8 * GIB)

    assert limits.solve_memory_limit_bytes == 4 * GIB


def test_the_floor_ignores_a_lower_fraction_and_is_capped_at_80_percent_of_the_memory() -> None:
    config = ComputeConfig(solve_memory_fraction=0.5)

    limits = config.calculate_memory_limits(_SOLVES_AT_ONCE, 2 * GIB)

    assert limits.solve_memory_limit_bytes == 1_717_986_918


def test_a_set_solve_limit_wins_over_the_fraction() -> None:
    config = ComputeConfig(solve_memory_limit_bytes=8 * GIB)

    limits = config.calculate_memory_limits(_SOLVES_AT_ONCE, _A_32_GIB_MACHINE)

    assert limits.solve_memory_limit_bytes == 8 * GIB


def test_a_set_query_limit_wins_over_the_derived_one() -> None:
    config = ComputeConfig(memory_limit_bytes=2 * GIB)

    limits = config.calculate_memory_limits(_SOLVES_AT_ONCE, _A_32_GIB_MACHINE)

    assert limits.memory_limit_bytes == 2 * GIB


def test_the_query_limit_left_out_is_a_quarter_of_a_set_solve_limit() -> None:
    config = ComputeConfig(solve_memory_limit_bytes=2 * GIB)

    limits = config.calculate_memory_limits(_SOLVES_AT_ONCE, _A_32_GIB_MACHINE)

    assert limits.memory_limit_bytes == 512 * MIB


def test_a_set_query_limit_at_or_above_the_derived_solve_limit_is_refused_naming_both() -> None:
    config = ComputeConfig(memory_limit_bytes=16 * GIB)

    with pytest.raises(InvalidConfigError) as raised:
        config.calculate_memory_limits(_SOLVES_AT_ONCE, _A_32_GIB_MACHINE)

    assert "solve_memory_limit_bytes" in str(raised.value)
    assert "memory_limit_bytes (17179869184)" in str(raised.value)


def test_a_derived_solve_limit_under_256_mib_is_refused_naming_the_memory_seen() -> None:
    config = ComputeConfig()

    with pytest.raises(InvalidConfigError, match="209715200"):
        config.calculate_memory_limits(_SOLVES_AT_ONCE, 200 * MIB)


def test_a_set_solve_limit_under_256_mib_is_accepted() -> None:
    config = ComputeConfig(memory_limit_bytes=MIB, solve_memory_limit_bytes=4 * MIB)

    limits = config.calculate_memory_limits(_SOLVES_AT_ONCE, 200 * MIB)

    assert limits.solve_memory_limit_bytes == 4 * MIB


@pytest.mark.parametrize("fraction", [0.09, 0.96])
def test_a_fraction_outside_its_range_is_refused(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig, fraction: float
) -> None:
    _use_config(
        monkeypatch, write_config, tmp_path, {"compute": {"solve_memory_fraction": fraction}}
    )

    with pytest.raises(InvalidConfigError, match="solve_memory_fraction"):
        get_config(ComputeConfig)


@pytest.mark.parametrize("fraction", [0.1, 0.95])
def test_a_fraction_at_either_end_of_its_range_is_accepted(fraction: float) -> None:
    assert ComputeConfig(solve_memory_fraction=fraction).solve_memory_fraction == fraction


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
    limits = ComputeConfig().calculate_memory_limits(_SOLVES_AT_ONCE, _A_32_GIB_MACHINE)

    assert limits.build_limits(tmp_path).spill_directory == tmp_path / SPILL_DIRECTORY


def test_the_solve_limits_carry_the_query_limit(tmp_path: Path) -> None:
    config = ComputeConfig(memory_limit_bytes=4096)

    limits = config.calculate_memory_limits(_SOLVES_AT_ONCE, _A_32_GIB_MACHINE)

    assert limits.build_limits(tmp_path).memory_limit_bytes == 4096


def test_the_solve_spills_somewhere_the_warehouse_does_not(tmp_path: Path) -> None:
    """Two processes, so two directories: one must not clear the other's files."""
    warehouse = StorageConfig(root_path=str(tmp_path)).duckdb_limits
    limits = ComputeConfig().calculate_memory_limits(_SOLVES_AT_ONCE, _A_32_GIB_MACHINE)

    solve = limits.build_limits(tmp_path)

    assert solve.spill_directory != warehouse.temp_directory


def test_raising_the_warehouse_budget_leaves_the_solve_budget_alone(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
) -> None:
    _use_config(monkeypatch, write_config, tmp_path, {"storage": {"duckdb_memory_limit_bytes": 99}})

    assert get_config(ComputeConfig).memory_limit_bytes is None


def test_raising_the_solve_budget_leaves_the_warehouse_budget_alone(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
) -> None:
    _use_config(monkeypatch, write_config, tmp_path, {"compute": {"memory_limit_bytes": 99}})

    assert get_config(StorageConfig).duckdb_memory_limit_bytes == DEFAULT_DUCKDB_MEMORY_LIMIT_BYTES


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


@pytest.mark.parametrize("solve_limit", [-1, 0, 3])
def test_a_solve_limit_too_small_for_a_query_limit_is_refused(solve_limit: int) -> None:
    with pytest.raises(ValueError, match="solve_memory_limit_bytes"):
        ComputeConfig(solve_memory_limit_bytes=solve_limit)


@pytest.mark.parametrize(
    ("visible_memory", "query_limit"),
    [
        pytest.param(32 * GIB, GIB, id="32 GiB machine"),
        pytest.param(2 * GIB, 512 * MIB, id="2 GiB container"),
    ],
)
def test_with_no_solve_limit_the_query_limit_is_a_quarter_of_the_visible_memory_up_to_1_gib(
    visible_memory: int, query_limit: int
) -> None:
    config = ComputeConfig(solve_memory_unlimited=True)

    limits = config.calculate_memory_limits(_ONE_SOLVE_AT_A_TIME, visible_memory)

    assert limits.solve_memory_limit_bytes is None
    assert limits.memory_limit_bytes == query_limit


def test_with_no_solve_limit_a_set_query_limit_is_kept() -> None:
    config = ComputeConfig(solve_memory_unlimited=True, memory_limit_bytes=2 * GIB)

    limits = config.calculate_memory_limits(_ONE_SOLVE_AT_A_TIME, _A_32_GIB_MACHINE)

    assert limits.memory_limit_bytes == 2 * GIB


def test_no_solve_limit_is_refused_beside_a_set_solve_limit(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig
) -> None:
    compute = {"solve_memory_unlimited": True, "solve_memory_limit_bytes": 8 * GIB}
    _use_config(monkeypatch, write_config, tmp_path, {"compute": compute})

    with pytest.raises(InvalidConfigError, match="solve_memory_unlimited") as raised:
        get_config(ComputeConfig)

    assert "solve_memory_limit_bytes" in str(raised.value)


@pytest.mark.parametrize("value", ["true", 1, "yes"])
def test_no_solve_limit_that_is_not_a_boolean_is_refused(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, write_config: WriteConfig, value: object
) -> None:
    # Arrange
    _use_config(monkeypatch, write_config, tmp_path, {"compute": {"solve_memory_unlimited": value}})

    # Act
    with pytest.raises(InvalidConfigError, match="solve_memory_unlimited"):
        get_config(ComputeConfig)


def test_no_solve_limit_is_refused_beside_more_than_one_solve_at_a_time() -> None:
    # Arrange
    config = ComputeConfig(solve_memory_unlimited=True)

    # Act
    with pytest.raises(InvalidConfigError, match="solve_memory_unlimited") as raised:
        config.calculate_memory_limits(_SOLVES_AT_ONCE, _A_32_GIB_MACHINE)

    # Assert
    assert "durable.worker_concurrency (2)" in str(raised.value)


@pytest.mark.parametrize(
    ("visible_memory", "measures_limit", "query_limit"),
    [
        pytest.param(_A_32_GIB_MACHINE, 2 * GIB, 512 * MIB, id="32 GiB machine"),
        pytest.param(8 * GIB, 2 * GIB, 512 * MIB, id="8 GiB machine"),
        pytest.param(2 * GIB, 1_717_986_918, 429_496_729, id="2 GiB container"),
    ],
)
def test_the_measures_job_gets_2_gib_by_default_capped_at_80_percent_of_the_memory(
    visible_memory: int, measures_limit: int, query_limit: int
) -> None:
    limits = ComputeConfig().calculate_memory_limits(_SOLVES_AT_ONCE, visible_memory)

    assert limits.measures_memory_limit_bytes == measures_limit
    assert limits.measures_query_limit_bytes == query_limit


def test_a_set_measures_limit_wins_over_the_default() -> None:
    config = ComputeConfig(measures_memory_limit_bytes=3 * GIB)

    limits = config.calculate_memory_limits(_SOLVES_AT_ONCE, _A_32_GIB_MACHINE)

    assert limits.measures_memory_limit_bytes == 3 * GIB
    assert limits.measures_query_limit_bytes == 768 * MIB


def test_the_measures_queries_get_no_more_than_1_gib() -> None:
    config = ComputeConfig(measures_memory_limit_bytes=16 * GIB)

    limits = config.calculate_memory_limits(_SOLVES_AT_ONCE, _A_32_GIB_MACHINE)

    assert limits.measures_query_limit_bytes == GIB


@pytest.mark.parametrize("visible_memory", [2 * GIB, 8 * GIB, _A_32_GIB_MACHINE])
def test_a_derived_solve_limit_is_never_below_the_default_measures_limit(
    visible_memory: int,
) -> None:
    """The two defaults are worked out apart, so the slot the solve limit reserves must
    still hold what the measures job may use. On a small machine the two are equal."""
    limits = ComputeConfig().calculate_memory_limits(_ONE_SOLVE_AT_A_TIME, visible_memory)

    assert limits.solve_memory_limit_bytes is not None
    assert limits.measures_memory_limit_bytes <= limits.solve_memory_limit_bytes


def test_a_set_query_limit_leaves_the_measures_queries_at_a_quarter_of_their_own_limit() -> None:
    config = ComputeConfig(memory_limit_bytes=4096, measures_memory_limit_bytes=2 * GIB)

    limits = config.calculate_memory_limits(_SOLVES_AT_ONCE, _A_32_GIB_MACHINE)

    assert limits.memory_limit_bytes == 4096
    assert limits.measures_query_limit_bytes == 512 * MIB


def test_no_solve_limit_leaves_the_measures_job_limited() -> None:
    config = ComputeConfig(solve_memory_unlimited=True)

    limits = config.calculate_memory_limits(_ONE_SOLVE_AT_A_TIME, _A_32_GIB_MACHINE)

    assert limits.solve_memory_limit_bytes is None
    assert limits.measures_memory_limit_bytes == 2 * GIB


@pytest.mark.parametrize("measures_limit", [-1, 0, 3])
def test_a_measures_limit_too_small_for_a_query_limit_is_refused(measures_limit: int) -> None:
    with pytest.raises(ValueError, match="measures_memory_limit_bytes"):
        ComputeConfig(measures_memory_limit_bytes=measures_limit)


def test_the_measures_limits_spill_where_they_are_asked_to(tmp_path: Path) -> None:
    limits = ComputeConfig().calculate_memory_limits(_SOLVES_AT_ONCE, _A_32_GIB_MACHINE)

    measures = limits.build_measures_limits_in(tmp_path / "work")

    assert measures.spill_directory == tmp_path / "work"
    assert measures.solve_memory_limit_bytes == 2 * GIB
    assert measures.memory_limit_bytes == 512 * MIB


@pytest.mark.parametrize("unlimited", [False, True])
def test_the_solve_limits_carry_the_visible_memory(tmp_path: Path, unlimited: bool) -> None:
    config = ComputeConfig(solve_memory_unlimited=unlimited)

    limits = config.calculate_memory_limits(_ONE_SOLVE_AT_A_TIME, _A_32_GIB_MACHINE)

    assert limits.build_limits(tmp_path).visible_memory_bytes == _A_32_GIB_MACHINE


def test_every_solve_limit_reads_what_the_process_holds_under_its_memory_limit(
    tmp_path: Path,
) -> None:
    """The process that applies the limit counts from where it applied, so the budget of a
    part must read that process, not the whole footprint."""
    limits = ComputeConfig().calculate_memory_limits(_SOLVES_AT_ONCE, _A_32_GIB_MACHINE)

    assert limits.build_limits_in(tmp_path).read_held_memory_bytes is read_held_memory_bytes
    assert (
        limits.build_measures_limits_in(tmp_path).read_held_memory_bytes is read_held_memory_bytes
    )
