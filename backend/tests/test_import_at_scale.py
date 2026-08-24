"""Fidelity of the import against a real solved network.

The working fixture is a solved TransitionZero network, not PyPSA-Eur: it imports
cleanly, and its 8760 hourly snapshots exercise the series path. A PyPSA-Eur-scale
fixture replaces it once one is available (see the pinned fixture manifest).
"""

from __future__ import annotations

from pathlib import Path

import pypsa
import pytest
import tz_ps_solver_pypsa  # noqa: F401  (registers the framework)

from tests.projection_check import check_projection
from tz_ps_composer.network import Network

WORKING_FIXTURE = Path(__file__).resolve().parents[2] / "data/pypsa/networks/solved_2030_base.nc"

pytestmark = pytest.mark.skipif(
    not WORKING_FIXTURE.is_file(), reason=f"the working import fixture is not at {WORKING_FIXTURE}"
)


@pytest.fixture(scope="module")
def imported() -> Network:
    return Network.import_file("pypsa", WORKING_FIXTURE)


@pytest.fixture(scope="module")
def source() -> pypsa.Network:
    return pypsa.Network(str(WORKING_FIXTURE))


@pytest.fixture(scope="module")
def result(source: pypsa.Network, imported: Network):  # type: ignore[no-untyped-def]
    return check_projection(source, imported)


class TestClassifiedOmissions:
    """NCI-C1: every omission the check can classify maps to a numbered exclusion."""

    def test_the_projection_check_finds_nothing_unexplained(self, result) -> None:  # type: ignore[no-untyped-def]
        assert result.unexplained == [], result.describe()

    def test_the_columns_pypsa_does_not_declare_are_carried(self, imported: Network) -> None:
        """These are inputs a fork of PyPSA added, and the import used to drop them:
        the metadata build walks PyPSA's declared defaults, so a column it does not
        declare was never looked at. They travel in `unmapped`, which is what lets the
        component keep its typed model."""
        undeclared = {
            "min_self_sufficiency",
            "generation_blend_share",
            "is_blend_or_ccs",
            "max_utilisation_rate",
            "min_utilisation_rate",
        }
        carried = [
            (component.component_type, field)
            for component in imported.model.components
            for field in component.unmapped
        ]
        assert len(carried) == 392
        assert {field for _, field in carried} == undeclared

    def test_every_non_empty_group_except_subnetwork_is_present(
        self, source: pypsa.Network, imported: Network
    ) -> None:
        for name, component in source.components.items():
            if not len(component.static) or name == "sub_networks":
                continue
            if name in {"line_types", "transformer_types"}:
                continue  # exclusion 4, checked by unit tests on classify_types
            assert imported.of_type(component.name), f"{name} imported nothing"

    def test_no_output_attribute_is_present_on_any_component(self, result) -> None:  # type: ignore[no-untyped-def]
        leaked = [f for f in result.unexplained if f.detail == "output attribute present"]
        assert leaked == []

    def test_network_level_metadata_is_absent(self, imported: Network) -> None:
        model = imported.model
        assert not hasattr(model, "crs")
        assert not hasattr(model, "meta")
        assert not hasattr(model, "snapshot_weightings")


class TestValues:
    """NCI-C2: values inside the projection match PyPSA's own read."""

    def test_no_attribute_disagrees_with_the_pypsa_side(self, result) -> None:  # type: ignore[no-untyped-def]
        assert result.mismatches == [], result.describe()

    def test_the_check_actually_compared_something(self, result) -> None:  # type: ignore[no-untyped-def]
        # Nothing was compared would make the assertion above vacuous.
        assert result.compared > 0


class TestAnUnexplainedOmission:
    """NCI-C3: tests the checker, not the import, so it runs on a constructed pair."""

    def test_a_removed_non_default_attribute_fails_the_check(self) -> None:
        source = pypsa.Network(name="constructed")
        source.add("Bus", "b0")
        source.add("Generator", "g0", bus="b0", p_nom=123.0)
        imported = Network.import_network("pypsa", source)
        generator = imported.get("Generator", "g0")
        assert generator is not None
        stripped = generator.model_copy(update={"p_nom": None})
        imported.model.add_or_replace(stripped)

        outcome = check_projection(source, imported)

        assert not outcome.ok
        named = [f for f in outcome.unexplained if f.attribute == "p_nom"]
        assert named, outcome.describe()
        assert named[0].component_type == "Generator"


class TestGenericFallbacks:
    """NCI-C4: components falling back to a generic model are counted and named."""

    def test_fallbacks_are_counted_and_named_without_failing_the_check(self, result) -> None:  # type: ignore[no-untyped-def]
        assert isinstance(result.fallback_types, dict)
        for component_type, count in result.fallback_types.items():
            assert isinstance(component_type, str) and count > 0
        # A registry gap is reported, not a failure: a fallback must not put anything
        # in `unexplained`, which is what would fail the check.
        fallen_back = {f.component_type for f in result.fallbacks}
        assert not [f for f in result.unexplained if f.component_type in fallen_back]
