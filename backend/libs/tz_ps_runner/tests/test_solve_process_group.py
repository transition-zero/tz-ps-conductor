from __future__ import annotations

import multiprocessing
import os
import sys

import pytest
from tz_ps_runner import solve_process_group
from tz_ps_runner.solve_process_group import SolveProcessGroup


def test_a_closed_windows_group_has_ended_and_takes_no_signal(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange: Windows, emulated: a job object stands in, and os has no killpg.
    terminated: list[int] = []
    monkeypatch.setattr(solve_process_group, "_IS_WINDOWS", True)
    monkeypatch.setattr(solve_process_group, "_start_a_job_for", lambda process: 7)
    monkeypatch.setattr(solve_process_group, "_terminate_the_job", terminated.append)
    monkeypatch.setattr(solve_process_group, "_close_the_job", lambda job: None)
    process = multiprocessing.get_context("spawn").Process(target=int)
    process.start()
    group = SolveProcessGroup(process)
    process.join()
    monkeypatch.delattr(os, "killpg", raising=False)

    # Act
    group.close()
    group.terminate()
    group.kill()

    # Assert
    assert group.has_ended()
    assert terminated == []


@pytest.mark.skipif(sys.platform == "win32", reason="a process group exists only on POSIX")
def test_a_closed_posix_group_has_ended_and_takes_no_signal(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Arrange: once joined, the solve process's id may name another process's group.
    signalled: list[tuple[int, int]] = []
    process = multiprocessing.get_context("spawn").Process(target=int)
    process.start()
    group = SolveProcessGroup(process)
    process.join()
    group.close()
    monkeypatch.setattr(os, "killpg", lambda pgid, signum: signalled.append((pgid, signum)))

    # Act
    group.terminate()
    group.kill()
    has_ended = group.has_ended()

    # Assert
    assert has_ended
    assert signalled == []
