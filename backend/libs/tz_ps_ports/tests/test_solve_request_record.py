from __future__ import annotations

from collections.abc import Sequence
from typing import cast

from tz_ps_models import HandoverKeys, LogLine, ObjectKey
from tz_ps_ports import (
    NetworkHandover,
    ObjectStore,
    SolveRequest,
    SolveRequestRecord,
)

# Never read or written: building a handover touches no object.
_STORE = cast(ObjectStore, object())


class _KeptLog:
    def write(self, lines: Sequence[LogLine]) -> None:
        pass


def _record(name: str) -> HandoverKeys:
    return HandoverKeys(
        topology=ObjectKey(f"{name}/topology.json"), series=ObjectKey(f"{name}/series.parquet")
    )


def _request() -> SolveRequest:
    return SolveRequest(
        solve_id="run-1",
        params={"time_limit": 60},
        method="optimize",
        input_handover=NetworkHandover.build_from_record(_record("input"), _STORE),
        output_handover=NetworkHandover.build_from_record(_record("output"), _STORE),
    )


def test_a_request_record_holds_the_framework_and_the_work() -> None:
    record = _request().build_record("PyPSA")

    assert record == SolveRequestRecord(
        framework="PyPSA",
        solve_id="run-1",
        params={"time_limit": 60},
        method="optimize",
        input_handover=_record("input"),
        output_handover=_record("output"),
    )


def test_a_request_built_from_its_record_addresses_the_same_handovers() -> None:
    # Arrange
    log = _KeptLog()

    # Act
    rebuilt = SolveRequest.build_from_record(_request().build_record("PyPSA"), _STORE, log)

    # Assert
    assert (rebuilt.solve_id, dict(rebuilt.params), rebuilt.method, rebuilt.log) == (
        "run-1",
        {"time_limit": 60},
        "optimize",
        log,
    )
    assert (rebuilt.input_handover.as_record(), rebuilt.output_handover.as_record()) == (
        _record("input"),
        _record("output"),
    )
