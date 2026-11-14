from __future__ import annotations

import numpy as np
import pytest
from tz_ps_testing.cfe_study import (
    CFE_BUYER,
    CFE_BUYER_LOAD_MW,
    CFE_DISCHARGE_EFFICIENCY,
    CFE_HOURS,
    CFE_NODE,
    CFE_NODE_LOAD_MW,
    CFE_TARGET,
)
from tz_ps_workflow_cfe import (
    BuyerExistsError,
    DuplicateNodeComponentError,
    NoCleanGeneratorError,
    NodeComponentNotFoundError,
    TimeVaryingCostError,
)
from tz_ps_workflow_cfe.steps import Technology, add_buyer

from tz_ps_composer import Network

_PPA = [Technology.ONWIND, Technology.SOLAR, Technology.BATTERY]


def _add_the_buyer(grid: Network, **changes: object) -> Network:
    arguments: dict[str, object] = {
        "node": CFE_NODE,
        "buyer": CFE_BUYER,
        "load_mw": CFE_BUYER_LOAD_MW,
        "target": CFE_TARGET,
        "technologies": _PPA,
    }
    arguments.update(changes)
    return add_buyer(grid, **arguments)  # type: ignore[arg-type]


def _read_value(net: Network, component_type: str, name: str, attribute: str) -> object:
    return net.get_component_handle(component_type, name).find_value(attribute)


def test_the_buyer_gets_its_own_bus_its_ppa_bus_and_its_certificate_bus(grid: Network) -> None:
    with_buyer = _add_the_buyer(grid)

    buses = {bus.name for bus in with_buyer.list_components("Bus")}

    assert {CFE_BUYER, f"{CFE_BUYER} ppa", f"{CFE_BUYER} certificates"} <= buses


def test_each_link_that_carries_clean_supply_reaches_the_certificate_bus(
    grid: Network,
) -> None:
    with_buyer = _add_the_buyer(grid)

    certificate_buses = {
        link.name: getattr(link, "bus2", None)
        for link in with_buyer.list_components("Link")
        if link.name.startswith(CFE_BUYER)
    }

    assert certificate_buses == {
        f"{CFE_BUYER} ppa": f"{CFE_BUYER} certificates",
        f"{CFE_BUYER} export": f"{CFE_BUYER} certificates",
        f"{CFE_BUYER} import": f"{CFE_BUYER} certificates",
        f"{CFE_BUYER} battery charger": f"{CFE_BUYER} certificates",
        f"{CFE_BUYER} battery discharger": f"{CFE_BUYER} certificates",
    }


@pytest.mark.parametrize(
    ("link", "expected"),
    [
        (f"{CFE_BUYER} ppa", 1.0),
        (f"{CFE_BUYER} export", -1.0),
        (f"{CFE_BUYER} battery charger", -1.0),
        (f"{CFE_BUYER} battery discharger", CFE_DISCHARGE_EFFICIENCY),
    ],
)
def test_each_link_counts_its_own_share_on_the_certificate_bus(
    grid: Network, link: str, expected: float
) -> None:
    with_buyer = _add_the_buyer(grid)

    assert _read_value(with_buyer, "Link", link, "efficiency2") == pytest.approx(expected)


def test_the_import_link_starts_from_a_grid_counted_as_fully_dirty(grid: Network) -> None:
    with_buyer = _add_the_buyer(grid)

    held = _read_value(with_buyer, "Link", f"{CFE_BUYER} import", "efficiency2")

    assert isinstance(held, np.ndarray)
    assert list(held) == [0.0] * CFE_HOURS


def test_the_import_link_is_lossless(grid: Network) -> None:
    """`set_grid_cfe_share` writes the share into `efficiency2` as it stands, and
    upstream multiplies the import by the link's own efficiency as well, so a link built
    with a loss would under-count the clean import."""
    with_buyer = _add_the_buyer(grid)

    assert _read_value(with_buyer, "Link", f"{CFE_BUYER} import", "efficiency") == 1.0


def test_the_buyers_own_load_is_the_whole_load_it_was_given(grid: Network) -> None:
    """The target scales the certificate load alone; the buyer still draws all its own
    power."""
    with_buyer = _add_the_buyer(grid)

    held = _read_value(with_buyer, "Load", f"{CFE_BUYER} load", "p_set")

    assert isinstance(held, np.ndarray)
    assert list(held) == [CFE_BUYER_LOAD_MW] * CFE_HOURS


def test_the_certificate_load_is_the_target_share_of_the_buyers_load(grid: Network) -> None:
    with_buyer = _add_the_buyer(grid)

    held = _read_value(with_buyer, "Load", f"{CFE_BUYER} certificate target", "p_set")

    assert isinstance(held, np.ndarray)
    assert list(held) == [CFE_TARGET * CFE_BUYER_LOAD_MW] * CFE_HOURS


def test_the_buyers_load_is_taken_out_of_the_nodes_own_load(grid: Network) -> None:
    """The network must carry the same total load as before, or the cost premium of a
    branch would count a load the base never had."""
    with_buyer = _add_the_buyer(grid)

    kept = _read_value(with_buyer, "Load", f"{CFE_NODE} load", "p_set")

    assert isinstance(kept, np.ndarray)
    assert list(kept) == [CFE_NODE_LOAD_MW - CFE_BUYER_LOAD_MW] * CFE_HOURS


def test_the_buyers_generators_copy_the_nodes_cost_and_profile(grid: Network) -> None:
    node_profile = _read_value(grid, "Generator", f"{CFE_NODE} onwind", "p_max_pu")
    assert isinstance(node_profile, np.ndarray)

    with_buyer = _add_the_buyer(grid)

    copied = _read_value(with_buyer, "Generator", f"{CFE_BUYER} onwind", "p_max_pu")
    assert isinstance(copied, np.ndarray)
    assert list(copied) == list(node_profile)
    assert _read_value(with_buyer, "Generator", f"{CFE_BUYER} onwind", "capital_cost") == 1100.0


def test_the_buyers_generators_stand_on_the_ppa_bus(grid: Network) -> None:
    """Their output reaches the certificate bus through the PPA link, and a Generator has
    one bus of its own."""
    with_buyer = _add_the_buyer(grid)

    generator = with_buyer.find_component("Generator", f"{CFE_BUYER} onwind")

    assert generator is not None
    assert getattr(generator, "bus", None) == f"{CFE_BUYER} ppa"


def test_the_buyer_without_a_battery_gets_no_battery_components(grid: Network) -> None:
    with_buyer = _add_the_buyer(grid, technologies=[Technology.ONWIND])

    names = {component.name for component in with_buyer.components}

    assert f"{CFE_BUYER} battery" not in names
    assert f"{CFE_BUYER} battery charger" not in names


def test_the_excess_constraint_and_the_battery_ratio_are_written(grid: Network) -> None:
    with_buyer = _add_the_buyer(grid)

    names = [constraint.name for constraint in with_buyer.constraints]

    assert names == [f"{CFE_BUYER} excess", f"{CFE_BUYER} battery ratio"]


def test_a_capped_ppa_writes_a_cap_over_the_buyers_generators(grid: Network) -> None:
    with_buyer = _add_the_buyer(grid, ppa_cap_mw=20.0)

    capped = [
        constraint
        for constraint in with_buyer.constraints
        if constraint.name == f"{CFE_BUYER} ppa cap"
    ]

    assert len(capped) == 1
    assert capped[0].expression == (
        f'sum(Generator[name in ("{CFE_BUYER} onwind", "{CFE_BUYER} solar")].p_nom) <= 20.0'
    )


def test_every_constraint_the_buyer_writes_resolves_on_the_network(grid: Network) -> None:
    with_buyer = _add_the_buyer(grid, ppa_cap_mw=20.0)

    with_buyer.validate()


def test_a_second_buyer_of_the_same_name_is_refused(grid: Network) -> None:
    with_buyer = _add_the_buyer(grid)

    with pytest.raises(BuyerExistsError):
        _add_the_buyer(with_buyer)


def test_a_node_with_no_generator_of_a_technology_is_refused(grid: Network) -> None:
    with pytest.raises(NodeComponentNotFoundError) as refusal:
        _add_the_buyer(grid, node="FR1 0", technologies=[Technology.SOLAR])

    assert "solar" in str(refusal.value)


def test_a_node_with_two_generators_of_one_technology_is_refused(grid: Network) -> None:
    grid.add_component(
        "Generator",
        f"{CFE_NODE} onwind offshore",
        bus=CFE_NODE,
        carrier="onwind",
        p_nom=10.0,
        capital_cost=900.0,
    )

    with pytest.raises(DuplicateNodeComponentError) as refusal:
        _add_the_buyer(grid, technologies=[Technology.ONWIND])

    assert f"{CFE_NODE} onwind offshore" in str(refusal.value)


def test_a_node_with_no_battery_is_refused_when_the_buyer_contracts_one(grid: Network) -> None:
    with pytest.raises(NodeComponentNotFoundError) as refusal:
        _add_the_buyer(grid, node="FR1 0", technologies=[Technology.BATTERY])

    assert "FR1 0 battery" in str(refusal.value)


def test_the_node_load_of_a_scalar_network_is_still_reduced() -> None:
    """A node whose load is one number, not a series, must still give up the buyer's
    share of it."""
    from tz_ps_testing.cfe_study import build_two_zone_network

    grid = build_two_zone_network()
    handle = grid.get_component_handle("Load", f"{CFE_NODE} load")
    handle.set(p_set=CFE_NODE_LOAD_MW)

    with_buyer = _add_the_buyer(grid)

    kept = _read_value(with_buyer, "Load", f"{CFE_NODE} load", "p_set")
    assert isinstance(kept, np.ndarray)
    assert list(kept) == [CFE_NODE_LOAD_MW - CFE_BUYER_LOAD_MW] * CFE_HOURS


def test_a_generator_whose_cost_is_a_curve_is_refused_not_read_as_zero(grid: Network) -> None:
    """find_value answers None for a curve, so a default would write a free generator."""
    grid.get_component_handle("Generator", f"{CFE_NODE} onwind").set_curve(
        capital_cost={0.0: 900.0, 100.0: 1200.0}
    )

    with pytest.raises(TimeVaryingCostError) as refusal:
        _add_the_buyer(grid)

    assert "capital_cost" in str(refusal.value)


def test_a_refused_buyer_leaves_the_nodes_load_as_it_was(grid: Network) -> None:
    """The constraints are built before any write, so a refusal there changes nothing. The
    cap over no clean generator is a refusal that happens after the plan is read."""
    before = np.asarray(_read_value(grid, "Load", f"{CFE_NODE} load", "p_set"))

    with pytest.raises(NoCleanGeneratorError):
        _add_the_buyer(grid, technologies=[Technology.BATTERY], ppa_cap_mw=20.0)

    after = np.asarray(_read_value(grid, "Load", f"{CFE_NODE} load", "p_set"))
    assert np.array_equal(after, before)


def test_a_ppa_cap_keeps_every_digit_it_was_given(grid: Network) -> None:
    with_buyer = _add_the_buyer(grid, ppa_cap_mw=1.23456789)

    (cap,) = [
        constraint for constraint in with_buyer.constraints if constraint.name.endswith("ppa cap")
    ]

    assert "1.23456789" in cap.expression


def test_a_ppa_cap_with_no_clean_generator_is_refused(grid: Network) -> None:
    """An empty name list is a syntax error in the expression grammar."""
    with pytest.raises(NoCleanGeneratorError) as refusal:
        _add_the_buyer(grid, technologies=[Technology.BATTERY], ppa_cap_mw=20.0)

    assert "ppa_cap_mw" in str(refusal.value)
