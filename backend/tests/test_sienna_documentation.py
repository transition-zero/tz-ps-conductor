"""The Sienna documentation under docs/examples/sienna/ holds what a modeller and the
benchmark team need, and what it says about the code still matches the code."""

from __future__ import annotations

import math
import re
from pathlib import Path
from typing import Final

import pytest
import tz_ps_sienna  # noqa: F401  (registers the framework, as discovery would)
from tz_ps_models import Framework
from tz_ps_sienna.preflight import DISPATCHED_CARRIED_TYPES
from tz_ps_testing.paths import REPOSITORY

from tests.support import sienna_example
from tests.support.sienna_example import report_the_example
from tests.support.sienna_provisioned import (
    hold_the_runtime,
    is_runtime_provisioned,
    report_no_runtime,
)

_DIRECTORY: Final = REPOSITORY / "docs" / "examples" / "sienna"
_PAGES: Final = {
    "methodology": "methodology.md",
    "how-to": "how-to.md",
    "reference": "reference.md",
    "known differences": "known-differences.md",
    "manual checks": "manual-checks.md",
}
_FORMULATIONS: Final = (
    "PTDFNetworkModel",
    "StaticBranch",
    "ThermalBasicDispatch",
    "RenewableFullDispatch",
    "FixedOutput",
    "StaticPowerLoad",
    "HydroDispatchRunOfRiver",
    "StorageDispatchWithReserves",
)
_POSTGRESQL: Final = "The PostgreSQL warehouse cannot save a Sienna network"
_OUTPUT_PAGES: Final = ("how-to", "reference")


def _read(directory: Path, page: str) -> str:
    return (directory / _PAGES[page]).read_text(encoding="utf-8")


def _list_missing(directory: Path) -> list[str]:
    """What the default documentation set lacks, one sentence per gap."""
    missing = [
        f"{name}: no page {file}"
        for name, file in _PAGES.items()
        if not (directory / file).is_file()
    ]
    if not (directory / sienna_example.NOTEBOOK.name).is_file():
        missing.append("tutorial notebook: no notebook")
    if missing:
        return missing
    return [
        *_list_missing_from_methodology(_read(directory, "methodology")),
        *_list_missing_from_how_to(_read(directory, "how-to")),
        *_list_missing_from_reference(_read(directory, "reference")),
        *[
            f"{page}: does not say {_POSTGRESQL!r}"
            for page in _OUTPUT_PAGES
            if _POSTGRESQL not in _read(directory, page)
        ],
    ]


def _list_missing_from_methodology(text: str) -> list[str]:
    unmodelled = ("commitment", "reserves", "forecasts")
    wanted = (*_FORMULATIONS, "BALANCE_SLACK_COST")
    return [
        *[f"methodology: does not name {name!r}" for name in wanted if name not in text],
        *[
            f"methodology: does not name {name!r}"
            for name in unmodelled
            if name not in text.lower()
        ],
    ]


def _list_missing_from_how_to(text: str) -> list[str]:
    wanted = (
        "make serve SIENNA=1",
        "tz-ps-composer provision sienna",
        "runtime_allowances",
        "start_up_seconds",
        sienna_example.NOTEBOOK.name,
    )
    return [f"how-to: does not name {name!r}" for name in wanted if name not in text]


def _list_missing_from_reference(text: str) -> list[str]:
    types = [t.name for t in Framework.get("Sienna").component_types]
    wanted = (
        *types,
        *sorted(DISPATCHED_CARRIED_TYPES),
        "-sienna",
        "provision sienna",
        "3 GiB",
        "forecast",
        "runtime_allowances",
        "maximum_solve_seconds",
        "writing_seconds",
        "solve_grace_seconds",
        "time_limit",
        "use_slacks",
        "solver_options",
    )
    return [f"reference: does not name {name!r}" for name in wanted if name not in text]


def test_the_default_documentation_set_exists() -> None:
    assert _list_missing(_DIRECTORY) == []


def test_the_documentation_check_names_what_a_page_lacks(tmp_path: Path) -> None:
    # Arrange
    for file in _PAGES.values():
        (tmp_path / file).write_text("empty", encoding="utf-8")
    (tmp_path / sienna_example.NOTEBOOK.name).write_text("{}", encoding="utf-8")

    # Act
    missing = _list_missing(tmp_path)

    # Assert
    assert "methodology: does not name 'PTDFNetworkModel'" in missing
    assert "how-to: does not name 'make serve SIENNA=1'" in missing
    assert "reference: does not name 'ThermalStandard'" in missing
    assert "reference: does not name 'ThermalMultiStart'" in missing
    assert f"how-to: does not say {_POSTGRESQL!r}" in missing
    assert _list_missing(tmp_path / "nowhere")[0].startswith("methodology: no page")


def test_the_pages_follow_the_writing_rules() -> None:
    problems = [
        f"{file}: {why}"
        for file in _PAGES.values()
        for why, pattern in {
            "an em dash": chr(0x2014),
            "the word bare": r"\bbare\b",
            "a seam": r"\bseams?\b",
            "a scenario or decision code": r"\b(?:TRC|OQ|OD|DD|INT)-[A-Z]?\d+",
            "a reference to local planning documents": r"docs/[c]ompass|[C]ompass",
        }.items()
        if re.search(pattern, (_DIRECTORY / file).read_text(encoding="utf-8"))
    ]
    assert problems == []


def test_the_known_differences_page_names_storage_end_state_and_thermal_minimums() -> None:
    # Arrange
    text = _read(_DIRECTORY, "known differences").lower()

    # Assert
    assert "storage end state" in text
    assert "cyclic_state_of_charge" in text
    assert "thermal minimum" in text
    assert "p_min_pu" in text
    assert "active_power_limits_min" in text


@pytest.mark.julia
def test_the_known_differences_page_states_the_agreement_the_comparison_measures() -> None:
    # Arrange
    with hold_the_runtime():
        if not is_runtime_provisioned():
            report_no_runtime()

        # Act
        report = report_the_example()

    # Assert
    text = _read(_DIRECTORY, "known differences")
    claim = re.search(r"differs by more than (1e-\d+)", text)
    assert claim is not None, "the page states no tolerance for the comparison"
    stated = float(claim.group(1))
    assert report["largest_dispatch_difference_mw"] < stated
    assert report["largest_flow_difference_mw"] < stated
    assert math.isclose(report["objective"], report["pypsa_objective"], rel_tol=stated)
