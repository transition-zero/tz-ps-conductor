"""ProcessSolver against stand-in solve processes: each test's process is a short script
that writes what a real solve process would, so no framework is needed."""

from __future__ import annotations

import sys
import textwrap
import threading
from collections.abc import Sequence
from datetime import UTC, datetime
from pathlib import Path

import pytest
from tz_ps_models import FailureReason, LogLine, LogSource, ObjectKey, SolveOptions
from tz_ps_ports import (
    NetworkHandover,
    SolveError,
    SolveErrorResponse,
    SolveRequest,
    TransientSolveError,
)
from tz_ps_runner import ProcessSolver, SolveProcessSettings, discard_left_solve_directories
from tz_ps_runner.process_files import (
    LOG_FILE,
    FileSolverLog,
    LogFileReader,
    find_response,
    read_request,
    write_response,
)
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

_POLL_SECONDS = 0.01
_WAIT_SECONDS = 10


class _Inner:
    framework = "pypsa"

    def __init__(self, *, is_provisioned: bool = True) -> None:
        self._is_provisioned = is_provisioned

    def is_provisioned(self) -> bool:
        return self._is_provisioned

    def solve(self, request: SolveRequest) -> NetworkHandover:
        raise AssertionError("the inner solver must not solve in this process")


_NARROWED = SolveOptions()


class _NarrowingInner(_Inner):
    def build_solve_options(self, declared: SolveOptions) -> SolveOptions:
        return _NARROWED


class _KeptLog:
    def __init__(self) -> None:
        self.lines: list[LogLine] = []
        self.received = threading.Event()

    def write(self, lines: Sequence[LogLine]) -> None:
        self.lines.extend(lines)
        self.received.set()


def _command(body: str) -> tuple[str, ...]:
    """A solve process whose work is ``body``, run with ``directory`` bound to its
    directory."""
    script = "import sys\nfrom pathlib import Path\ndirectory = Path(sys.argv[1])\n"
    return (sys.executable, "-c", script + textwrap.dedent(body))


def _solver(tmp_path: Path, body: str, inner: _Inner | None = None) -> ProcessSolver:
    settings = SolveProcessSettings(_command(body), tmp_path / "work", _POLL_SECONDS)
    return ProcessSolver(inner or _Inner(), settings)


def _handover(name: str) -> NetworkHandover:
    return NetworkHandover(
        InMemoryObjectStore(),
        topology=ObjectKey(f"{name}/topology.json"),
        series=ObjectKey(f"{name}/series.parquet"),
    )


def _request(log: _KeptLog | None = None) -> SolveRequest:
    return SolveRequest(
        solve_id="run-1",
        params={"time_limit": 60},
        input_handover=_handover("input"),
        output_handover=_handover("output"),
        log=log or _KeptLog(),
    )


_WRITE_SOLVED = """
from tz_ps_ports import SolvedResponse
from tz_ps_runner.process_files import write_response
write_response(directory, SolvedResponse())
"""


def test_a_solved_process_answers_the_output_handover(tmp_path: Path) -> None:
    request = _request()

    handover = _solver(tmp_path, _WRITE_SOLVED).solve(request)

    assert handover is request.output_handover


def test_the_process_reads_the_request_it_was_given(tmp_path: Path) -> None:
    # Arrange
    seen = tmp_path / "seen"
    seen.mkdir()
    body = f"""
    import shutil
    from tz_ps_ports import SolvedResponse
    from tz_ps_runner.process_files import REQUEST_FILE, write_response
    shutil.copy(directory / REQUEST_FILE, Path({str(seen)!r}) / REQUEST_FILE)
    write_response(directory, SolvedResponse())
    """
    request = _request()

    # Act
    _solver(tmp_path, body).solve(request)

    # Assert
    copy = read_request(seen)
    assert (copy.framework, copy.solve_id, copy.params) == ("pypsa", "run-1", {"time_limit": 60})
    assert (copy.input_handover, copy.output_handover) == (
        request.input_handover.as_record(),
        request.output_handover.as_record(),
    )


@pytest.mark.parametrize(
    ("reason", "detail"),
    [
        (FailureReason.INFEASIBLE, "pypsa solve warning: infeasible"),
        (FailureReason.OUT_OF_MEMORY, "the solve went over its memory limit of 3.5 GiB"),
    ],
)
def test_a_refused_process_raises_the_reason_it_wrote(
    tmp_path: Path, reason: FailureReason, detail: str
) -> None:
    body = f"""
    from tz_ps_models import FailureReason
    from tz_ps_ports import SolveErrorResponse
    from tz_ps_runner.process_files import write_response
    response = SolveErrorResponse(reason=FailureReason({reason.value!r}), detail={detail!r})
    write_response(directory, response)
    """

    with pytest.raises(SolveError) as raised:
        _solver(tmp_path, body).solve(_request())

    assert (raised.value.reason, raised.value.detail) == (reason, detail)


def test_a_transient_failure_in_the_process_is_raised_as_transient(tmp_path: Path) -> None:
    body = """
    from tz_ps_ports import TransientSolveErrorResponse
    from tz_ps_runner.process_files import write_response
    write_response(directory, TransientSolveErrorResponse(detail="the object store did not answer"))
    """

    with pytest.raises(TransientSolveError, match="the object store did not answer"):
        _solver(tmp_path, body).solve(_request())


def test_a_process_that_writes_no_response_is_a_solver_error_naming_its_exit_code(
    tmp_path: Path,
) -> None:
    with pytest.raises(SolveError) as raised:
        _solver(tmp_path, "sys.exit(7)").solve(_request())

    assert (raised.value.reason, raised.value.detail) == (
        FailureReason.SOLVER_ERROR,
        "the solve process exited with code 7 and wrote no response",
    )


def test_the_log_is_passed_on_while_the_process_still_runs(tmp_path: Path) -> None:
    # Arrange: the process ends only once the line it wrote has reached the log.
    release = tmp_path / "release"
    body = f"""
    import time
    from datetime import UTC, datetime
    from tz_ps_models import LogLine, LogSource
    from tz_ps_ports import SolvedResponse
    from tz_ps_runner.process_files import FileSolverLog, write_response
    FileSolverLog(directory).write(
        [LogLine(at=datetime.now(UTC), source=LogSource.SOLVER, text="Running HiGHS")]
    )
    deadline = time.monotonic() + {_WAIT_SECONDS}
    while not Path({str(release)!r}).exists() and time.monotonic() < deadline:
        time.sleep(0.01)
    if Path({str(release)!r}).exists():
        write_response(directory, SolvedResponse())
    """
    log = _KeptLog()
    threading.Thread(target=_release_on_first_line, args=(log, release), daemon=True).start()

    # Act
    _solver(tmp_path, body).solve(_request(log))

    # Assert
    assert [(line.source, line.text) for line in log.lines] == [(LogSource.SOLVER, "Running HiGHS")]


def _release_on_first_line(log: _KeptLog, release: Path) -> None:
    if log.received.wait(_WAIT_SECONDS):
        release.touch()


def test_the_last_lines_are_passed_on_after_the_process_ends(tmp_path: Path) -> None:
    body = """
    from datetime import UTC, datetime
    from tz_ps_models import LogLine, LogSource
    from tz_ps_ports import SolvedResponse
    from tz_ps_runner.process_files import FileSolverLog, write_response
    at = datetime.now(UTC)
    FileSolverLog(directory).write(
        [LogLine(at=at, source=LogSource.SOLVER, text=text) for text in ("one", "two")]
    )
    write_response(directory, SolvedResponse())
    """
    log = _KeptLog()

    _solver(tmp_path, body).solve(_request(log))

    assert [line.text for line in log.lines] == ["one", "two"]


def test_the_solve_directory_is_removed_when_the_solve_ends(tmp_path: Path) -> None:
    _solver(tmp_path, _WRITE_SOLVED).solve(_request())

    assert list((tmp_path / "work").iterdir()) == []


def test_the_solve_directory_is_removed_when_the_solve_fails(tmp_path: Path) -> None:
    with pytest.raises(SolveError):
        _solver(tmp_path, "sys.exit(1)").solve(_request())

    assert list((tmp_path / "work").iterdir()) == []


def test_provisioning_is_the_inner_solvers(tmp_path: Path) -> None:
    solver = _solver(tmp_path, _WRITE_SOLVED, _Inner(is_provisioned=False))

    assert (solver.framework, solver.is_provisioned()) == ("pypsa", False)


def test_the_options_are_the_inner_solvers(tmp_path: Path) -> None:
    declared = SolveOptions()
    narrowing = _solver(tmp_path, _WRITE_SOLVED, _NarrowingInner())
    plain = _solver(tmp_path, _WRITE_SOLVED, _Inner())

    assert narrowing.build_solve_options(declared) is _NARROWED
    assert plain.build_solve_options(declared) is declared


def test_left_solve_directories_are_discarded(tmp_path: Path) -> None:
    left = tmp_path / "work" / "0123abcd"
    left.mkdir(parents=True)
    (left / "request.json").write_text("{}")

    discard_left_solve_directories(tmp_path / "work")

    assert list((tmp_path / "work").iterdir()) == []


def test_discarding_from_a_directory_that_does_not_exist_does_nothing(tmp_path: Path) -> None:
    discard_left_solve_directories(tmp_path / "absent")

    assert not (tmp_path / "absent").exists()


def test_a_response_reads_back_as_written(tmp_path: Path) -> None:
    response = SolveErrorResponse(reason=FailureReason.INFEASIBLE, detail="no feasible dispatch")

    write_response(tmp_path, response)

    assert find_response(tmp_path) == response


def test_a_line_the_writer_has_not_finished_waits_for_the_next_read(tmp_path: Path) -> None:
    # Arrange
    log = _KeptLog()
    reader = LogFileReader(tmp_path, log)
    line = LogLine(at=datetime.now(UTC), source=LogSource.SOLVER, text="Presolving model")
    whole = line.model_dump_json() + "\n"
    (tmp_path / LOG_FILE).write_text(whole[:10])

    # Act
    reader.pass_on_new_lines()
    with (tmp_path / LOG_FILE).open("a") as file:
        file.write(whole[10:])
    reader.pass_on_new_lines()

    # Assert
    assert log.lines == [line]


def test_a_line_that_is_not_a_log_line_is_skipped(tmp_path: Path) -> None:
    log = _KeptLog()
    line = LogLine(at=datetime.now(UTC), source=LogSource.SOLVER, text="Iteration 1")
    (tmp_path / LOG_FILE).write_text("not json\n")
    FileSolverLog(tmp_path).write([line])

    LogFileReader(tmp_path, log).pass_on_new_lines()

    assert log.lines == [line]
