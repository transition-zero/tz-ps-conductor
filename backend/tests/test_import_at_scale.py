"""Fidelity of the import, checked attribute by attribute against PyPSA's own read.

`check_projection` walks the source network and the imported model together and reports
anything it cannot account for. Running it needs a network, not a particular one, so the
suite writes its own: a representative file, one carrying thousands of components, and
one an older PyPSA wrote. A solved TransitionZero network with 8760 hourly snapshots is
added when a local copy exists, which is the only case here nobody constructed.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pypsa
import pytest
import tz_ps_solver_pypsa  # noqa: F401  (registers the framework)
from tz_ps_testing.paths import REPOSITORY

from tests.generated_networks import OLD_WRITER
from tests.projection_check import check_projection
from tz_ps_conductor.network import Network

# Not in the repository, so this is absent on a fresh clone and in CI.
WORKING_FIXTURE = REPOSITORY / "data/pypsa/networks/solved_2030_base.nc"

_BY_SESSION_FIXTURE = {
    "generated": "generated_network_file",
    "at_scale": "generated_network_file_at_scale",
}


@pytest.fixture(scope="module", params=["generated", "at_scale", "old_writer", "pinned"])
def network_file(request: pytest.FixtureRequest) -> Path:
    if request.param == "pinned":
        if not WORKING_FIXTURE.is_file():
            pytest.skip(f"the working import fixture is not at {WORKING_FIXTURE}")
        return WORKING_FIXTURE
    if request.param == "old_writer":
        return OLD_WRITER
    path: Path = request.getfixturevalue(_BY_SESSION_FIXTURE[request.param])
    return path


@pytest.fixture(scope="module")
def from_the_working_fixture() -> Network:
    if not WORKING_FIXTURE.is_file():
        pytest.skip(f"the working import fixture is not at {WORKING_FIXTURE}")
    return Network.load_network_file("pypsa", WORKING_FIXTURE)


@pytest.fixture(scope="module")
def imported(network_file: Path) -> Network:
    return Network.load_network_file("pypsa", network_file)


@pytest.fixture(scope="module")
def source(network_file: Path) -> pypsa.Network:
    return pypsa.Network(str(network_file))


@pytest.fixture(scope="module")
def result(source: pypsa.Network, imported: Network) -> Any:
    return check_projection(source, imported)


class TestClassifiedOmissions:
    """Every omission the check reports is one it can explain."""

    def test_the_projection_check_finds_nothing_unexplained(self, result: Any) -> None:
        assert result.unexplained == [], result.describe()

    def test_every_non_empty_group_except_subnetwork_is_present(
        self, source: pypsa.Network, imported: Network
    ) -> None:
        for name, component in source.components.items():
            if not len(component.static) or name == "sub_networks":
                continue
            if name in {"line_types", "transformer_types"}:
                continue  # the shipped type catalogues, covered by build_type_names_to_keep tests
            assert imported.list_components(component.name), f"{name} imported nothing"

    def test_no_output_attribute_is_present_on_any_component(self, result: Any) -> None:
        leaked = [f for f in result.unexplained if f.detail == "output attribute present"]
        assert leaked == []

    def test_network_level_metadata_is_absent(self, imported: Network) -> None:
        model = imported.model
        assert not hasattr(model, "crs")
        assert not hasattr(model, "meta")

    def test_the_snapshot_weightings_are_pypsas(
        self, source: pypsa.Network, imported: Network
    ) -> None:
        expected = {
            str(name): tuple(source.snapshot_weightings[name])
            for name in source.snapshot_weightings.columns
        }
        assert imported.snapshot_weightings == expected


class TestValues:
    """Values inside the projection match PyPSA's own read."""

    def test_no_attribute_disagrees_with_the_pypsa_side(self, result: Any) -> None:
        assert result.mismatches == [], result.describe()

    def test_the_check_actually_compared_something(self, result: Any) -> None:
        # Nothing was compared would make the assertion above pass without comparing.
        assert result.compared > 0


class TestTheForkedColumnsInTheWorkingFixture:
    """Counts that belong to one particular file, so they are asserted only against it.

    These are inputs a fork of PyPSA added, and the import used to drop them: the
    metadata build walks PyPSA's declared defaults, so a column it does not declare was
    never looked at. They travel in `unmapped`, which is what lets the component keep
    its typed model. No generated network can stand in, because the point is a column
    the pinned runtime has never heard of.
    """

    def test_the_columns_pypsa_does_not_declare_are_carried(
        self, from_the_working_fixture: Network
    ) -> None:
        undeclared = {
            "min_self_sufficiency",
            "generation_blend_share",
            "is_blend_or_ccs",
            "max_utilisation_rate",
            "min_utilisation_rate",
        }
        carried = [
            (component.component_type, field)
            for component in from_the_working_fixture.model.components
            for field in component.unmapped
        ]

        assert len(carried) == 392
        assert {field for _, field in carried} == undeclared


class TestAnUnexplainedOmission:
    """Tests the checker, not the import, so it runs on a constructed pair."""

    def test_a_removed_non_default_attribute_fails_the_check(self) -> None:
        source = pypsa.Network(name="constructed")
        source.add("Bus", "b0")
        source.add("Generator", "g0", bus="b0", p_nom=123.0)
        imported = Network.import_network("pypsa", source)
        generator = imported.find_component("Generator", "g0")
        assert generator is not None
        stripped = generator.model_copy(update={"p_nom": None})
        imported.model.add_or_replace(stripped)

        outcome = check_projection(source, imported)

        assert not outcome.ok
        named = [f for f in outcome.unexplained if f.attribute == "p_nom"]
        assert named, outcome.describe()
        assert named[0].component_type == "Generator"


class TestGenericFallbacks:
    """Components falling back to a generic model are counted and named."""

    def test_fallbacks_are_counted_and_named_without_failing_the_check(self, result: Any) -> None:
        assert isinstance(result.fallback_types, dict)
        for component_type, count in result.fallback_types.items():
            assert isinstance(component_type, str) and count > 0
        # A registry gap is reported, not a failure: a fallback must not put anything
        # in `unexplained`, which is what would fail the check.
        fallen_back = {f.component_type for f in result.fallbacks}
        assert not [f for f in result.unexplained if f.component_type in fallen_back]
