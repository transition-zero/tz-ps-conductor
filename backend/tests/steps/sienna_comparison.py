"""Steps for the comparison of a Sienna and a PyPSA solve of c_sys5. The c_sys5 example
notebook solves both and builds the frames, so these steps run it and read what it reports."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

import pytest
from pytest_bdd import given, then, when

from tests.support.sienna_example import report_the_example
from tests.support.sienna_files import read_c_sys5
from tests.support.sienna_provisioned import (
    find_provisioned_runtime,
    hold_the_runtime,
    report_no_runtime,
)


@dataclass
class SiennaComparisonContext:
    report: dict[str, Any] = field(default_factory=dict)
    frames: dict[str, Any] = field(default_factory=dict)


@pytest.fixture
def sienna_comparison_context() -> SiennaComparisonContext:
    return SiennaComparisonContext()


@given("c_sys5 solved as a Sienna network and as a PyPSA network")
def _(sienna_comparison_context: SiennaComparisonContext) -> None:
    with hold_the_runtime():
        if find_provisioned_runtime() is None:
            report_no_runtime()
        sienna_comparison_context.report = report_the_example()


@when("the benchmark engineer builds a results frame for each")
def _(sienna_comparison_context: SiennaComparisonContext) -> None:
    report = sienna_comparison_context.report
    sienna_comparison_context.frames = {
        "sienna": report["sienna_generators"],
        "pypsa": report["pypsa_generators"],
    }


@then("both frames have a generator active power column per generator")
def _(sienna_comparison_context: SiennaComparisonContext) -> None:
    generators = sorted(
        record["name"] for record in read_c_sys5().document["components"]["ThermalStandard"]
    )
    assert sorted(sienna_comparison_context.frames["sienna"]) == generators
    assert sorted(sienna_comparison_context.frames["pypsa"]) == generators


@then("the frames join on snapshot and generator name")
def _(sienna_comparison_context: SiennaComparisonContext) -> None:
    report = sienna_comparison_context.report
    pairs = report["snapshots"] * len(sienna_comparison_context.frames["sienna"])
    assert report["same_snapshots"]
    assert report["comparison_index"] == ["snapshot", "generator"]
    assert (report["joined_rows"], report["complete_rows"]) == (pairs, pairs), report
