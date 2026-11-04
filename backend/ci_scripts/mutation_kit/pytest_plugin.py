from __future__ import annotations

import json
import os
from collections.abc import Generator
from pathlib import Path
from typing import Any

import pytest

# The kit loads this module into the pytest processes it starts, by name, so it must
# import nothing from the rest of the kit.
RECORD_PATH_VARIABLE = "MUTATION_KIT_RECORD"
_METADATA = "mutation_kit"
_session = {"is_xdist_worker": False}


def pytest_configure(config: pytest.Config) -> None:
    """Not ``PYTEST_XDIST_WORKER``: a pytest the kit starts from inside an xdist worker
    inherits that variable without being a worker."""
    _session["is_xdist_worker"] = hasattr(config, "workerinput")


@pytest.hookimpl(wrapper=True)
def pytest_runtest_makereport(
    item: pytest.Item, call: pytest.CallInfo[None]
) -> Generator[None, pytest.TestReport, pytest.TestReport]:
    report = yield
    report.user_properties.append((_METADATA, _describe_item(item)))
    return report


def pytest_runtest_logreport(report: pytest.TestReport) -> None:
    _write(_describe_report(report))


def pytest_collectreport(report: pytest.CollectReport) -> None:
    if report.failed:
        _write({"test": report.nodeid, "when": "collect", "outcome": "failed"} | _crash(report))


def _write(row: dict[str, Any]) -> None:
    path = os.environ.get(RECORD_PATH_VARIABLE)
    if path is None or _session["is_xdist_worker"]:
        return
    with open(path, "a", encoding="utf-8") as sink:
        sink.write(json.dumps(row | {"duration_s": row.get("duration_s", 0.0)}) + "\n")


def _crash(report: pytest.TestReport | pytest.CollectReport) -> dict[str, Any]:
    """A collection error has no crash entry, only text, whose last line names the error."""
    message = getattr(getattr(report.longrepr, "reprcrash", None), "message", None)
    if message is None:
        message = (str(report.longrepr).strip().splitlines() or [""])[-1]
    return {"message": message}


def _describe_item(item: pytest.Item) -> dict[str, Any]:
    return {
        "file": item.nodeid.partition("::")[0],
        "markers": sorted({marker.name for marker in item.iter_markers()}),
        "feature": _find_feature_file(item),
    }


def _find_feature_file(item: pytest.Item) -> str | None:
    try:
        from pytest_bdd.scenario import scenario_wrapper_template_registry
    except ImportError:
        return None
    function = getattr(item, "obj", None)
    scenario = None if function is None else scenario_wrapper_template_registry.get(function)
    return None if scenario is None else _build_path(Path(scenario.feature.filename), item)


def _build_path(path: Path, item: pytest.Item) -> str:
    root = item.config.rootpath
    return path.relative_to(root).as_posix() if path.is_relative_to(root) else str(path)


def _describe_report(report: pytest.TestReport) -> dict[str, Any]:
    metadata: dict[str, Any] = dict(report.user_properties).get(_METADATA, {})  # type: ignore[assignment]
    described = metadata | {
        "test": report.nodeid,
        "when": report.when,
        "outcome": report.outcome,
        "duration_s": report.duration,
        "message": None,
    }
    return described | _crash(report) if report.failed else described
