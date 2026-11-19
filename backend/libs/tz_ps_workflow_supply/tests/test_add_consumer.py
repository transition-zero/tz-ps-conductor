from __future__ import annotations

import numpy as np
import pytest
from tz_ps_testing.supply_study import (
    STUDY_CONSUMER,
    STUDY_CONSUMER_LOAD_MW,
    STUDY_DISCHARGE_EFFICIENCY,
    STUDY_HOURS,
    STUDY_NODE,
    STUDY_NODE_LOAD_MW,
    STUDY_TARGET,
)
from tz_ps_workflow_supply import (
    ConsumerExistsError,
    DuplicateNodeComponentError,
    NoContractedGeneratorError,
    NodeComponentNotFoundError,
    TimeVaryingCostError,
)
from tz_ps_workflow_supply.steps import Technology, add_consumer

from tz_ps_conductor import Network

_CONTRACTED = [Technology.ONWIND, Technology.SOLAR, Technology.BATTERY]


def _add_the_consumer(grid: Network, **changes: object) -> Network:
    arguments: dict[str, object] = {
        "node": STUDY_NODE,
        "consumer": STUDY_CONSUMER,
        "load_mw": STUDY_CONSUMER_LOAD_MW,
        "target": STUDY_TARGET,
        "technologies": _CONTRACTED,
    }
    arguments.update(changes)
    return add_consumer(grid, **arguments)  # type: ignore[arg-type]


def _read_value(net: Network, component_type: str, name: str, attribute: str) -> object:
    return net.get_component_handle(component_type, name).find_value(attribute)


def test_the_consumer_gets_its_own_bus_its_contracted_bus_and_its_certificate_bus(
    grid: Network,
) -> None:
    with_consumer = _add_the_consumer(grid)

    buses = {bus.name for bus in with_consumer.list_components("Bus")}

    assert {
        STUDY_CONSUMER,
        f"{STUDY_CONSUMER} contracted",
        f"{STUDY_CONSUMER} certificates",
    } <= buses


def test_each_link_that_carries_clean_supply_reaches_the_certificate_bus(
    grid: Network,
) -> None:
    with_consumer = _add_the_consumer(grid)

    certificate_buses = {
        link.name: getattr(link, "bus2", None)
        for link in with_consumer.list_components("Link")
        if link.name.startswith(STUDY_CONSUMER)
    }

    assert certificate_buses == {
        f"{STUDY_CONSUMER} contracted": f"{STUDY_CONSUMER} certificates",
        f"{STUDY_CONSUMER} export": f"{STUDY_CONSUMER} certificates",
        f"{STUDY_CONSUMER} import": f"{STUDY_CONSUMER} certificates",
        f"{STUDY_CONSUMER} battery charger": f"{STUDY_CONSUMER} certificates",
        f"{STUDY_CONSUMER} battery discharger": f"{STUDY_CONSUMER} certificates",
    }


@pytest.mark.parametrize(
    ("link", "expected"),
    [
        (f"{STUDY_CONSUMER} contracted", 1.0),
        (f"{STUDY_CONSUMER} export", -1.0),
        (f"{STUDY_CONSUMER} battery charger", -1.0),
        (f"{STUDY_CONSUMER} battery discharger", STUDY_DISCHARGE_EFFICIENCY),
    ],
)
def test_each_link_counts_its_own_share_on_the_certificate_bus(
    grid: Network, link: str, expected: float
) -> None:
    with_consumer = _add_the_consumer(grid)

    assert _read_value(with_consumer, "Link", link, "efficiency2") == pytest.approx(expected)


def test_the_import_link_starts_from_a_grid_counted_as_fully_dirty(grid: Network) -> None:
    with_consumer = _add_the_consumer(grid)

    held = _read_value(with_consumer, "Link", f"{STUDY_CONSUMER} import", "efficiency2")

    assert isinstance(held, np.ndarray)
    assert list(held) == [0.0] * STUDY_HOURS


def test_the_import_link_is_lossless(grid: Network) -> None:
    """`set_import_share` writes the share into `efficiency2` as it stands, and PyPSA
    multiplies the import by the link's own efficiency as well, so a link built with a
    loss would under-count the import."""
    with_consumer = _add_the_consumer(grid)

    assert _read_value(with_consumer, "Link", f"{STUDY_CONSUMER} import", "efficiency") == 1.0


def test_the_consumers_own_load_is_the_whole_load_it_was_given(grid: Network) -> None:
    """The target scales the certificate load alone; the consumer still draws all its own
    power."""
    with_consumer = _add_the_consumer(grid)

    held = _read_value(with_consumer, "Load", f"{STUDY_CONSUMER} load", "p_set")

    assert isinstance(held, np.ndarray)
    assert list(held) == [STUDY_CONSUMER_LOAD_MW] * STUDY_HOURS


def test_the_certificate_load_is_the_target_share_of_the_consumers_load(grid: Network) -> None:
    with_consumer = _add_the_consumer(grid)

    held = _read_value(with_consumer, "Load", f"{STUDY_CONSUMER} certificate target", "p_set")

    assert isinstance(held, np.ndarray)
    assert list(held) == [STUDY_TARGET * STUDY_CONSUMER_LOAD_MW] * STUDY_HOURS


def test_the_consumers_load_is_taken_out_of_the_nodes_own_load(grid: Network) -> None:
    """The network must carry the same total load as before, or the cost premium of a
    branch would count a load the base never had."""
    with_consumer = _add_the_consumer(grid)

    kept = _read_value(with_consumer, "Load", f"{STUDY_NODE} load", "p_set")

    assert isinstance(kept, np.ndarray)
    assert list(kept) == [STUDY_NODE_LOAD_MW - STUDY_CONSUMER_LOAD_MW] * STUDY_HOURS


def test_the_consumers_generators_copy_the_nodes_cost_and_profile(grid: Network) -> None:
    node_profile = _read_value(grid, "Generator", f"{STUDY_NODE} onwind", "p_max_pu")
    assert isinstance(node_profile, np.ndarray)

    with_consumer = _add_the_consumer(grid)

    copied = _read_value(with_consumer, "Generator", f"{STUDY_CONSUMER} onwind", "p_max_pu")
    assert isinstance(copied, np.ndarray)
    assert list(copied) == list(node_profile)
    assert (
        _read_value(with_consumer, "Generator", f"{STUDY_CONSUMER} onwind", "capital_cost")
        == 1100.0
    )


def test_the_consumers_generators_stand_on_the_contracted_bus(grid: Network) -> None:
    """Their output reaches the certificate bus through the contracted link, and a
    Generator has
    one bus of its own."""
    with_consumer = _add_the_consumer(grid)

    generator = with_consumer.find_component("Generator", f"{STUDY_CONSUMER} onwind")

    assert generator is not None
    assert getattr(generator, "bus", None) == f"{STUDY_CONSUMER} contracted"


def test_the_consumer_without_a_battery_gets_no_battery_components(grid: Network) -> None:
    with_consumer = _add_the_consumer(grid, technologies=[Technology.ONWIND])

    names = {component.name for component in with_consumer.components}

    assert f"{STUDY_CONSUMER} battery" not in names
    assert f"{STUDY_CONSUMER} battery charger" not in names


def test_the_excess_constraint_and_the_battery_ratio_are_written(grid: Network) -> None:
    with_consumer = _add_the_consumer(grid)

    names = [constraint.name for constraint in with_consumer.constraints]

    assert names == [f"{STUDY_CONSUMER} excess", f"{STUDY_CONSUMER} battery ratio"]


def test_a_capped_contract_writes_a_cap_over_the_consumers_generators(grid: Network) -> None:
    with_consumer = _add_the_consumer(grid, contracted_cap_mw=20.0)

    capped = [
        constraint
        for constraint in with_consumer.constraints
        if constraint.name == f"{STUDY_CONSUMER} contracted cap"
    ]

    assert len(capped) == 1
    assert capped[0].expression == (
        f'sum(Generator[name in ("{STUDY_CONSUMER} onwind", '
        f'"{STUDY_CONSUMER} solar")].p_nom) <= 20.0'
    )


def test_every_constraint_the_consumer_writes_resolves_on_the_network(grid: Network) -> None:
    with_consumer = _add_the_consumer(grid, contracted_cap_mw=20.0)

    with_consumer.validate()


def test_a_second_consumer_of_the_same_name_is_refused(grid: Network) -> None:
    with_consumer = _add_the_consumer(grid)

    with pytest.raises(ConsumerExistsError):
        _add_the_consumer(with_consumer)


def test_a_node_with_no_generator_of_a_technology_is_refused(grid: Network) -> None:
    with pytest.raises(NodeComponentNotFoundError) as refusal:
        _add_the_consumer(grid, node="FR1 0", technologies=[Technology.SOLAR])

    assert "solar" in str(refusal.value)


def test_a_node_with_two_generators_of_one_technology_is_refused(grid: Network) -> None:
    grid.add_component(
        "Generator",
        f"{STUDY_NODE} onwind offshore",
        bus=STUDY_NODE,
        carrier="onwind",
        p_nom=10.0,
        capital_cost=900.0,
    )

    with pytest.raises(DuplicateNodeComponentError) as refusal:
        _add_the_consumer(grid, technologies=[Technology.ONWIND])

    assert f"{STUDY_NODE} onwind offshore" in str(refusal.value)


def test_a_node_with_no_battery_is_refused_when_the_consumer_contracts_one(grid: Network) -> None:
    with pytest.raises(NodeComponentNotFoundError) as refusal:
        _add_the_consumer(grid, node="FR1 0", technologies=[Technology.BATTERY])

    assert "FR1 0 battery" in str(refusal.value)


def test_the_node_load_of_a_scalar_network_is_still_reduced() -> None:
    """A node whose load is one number, not a series, must still give up the consumer's
    share of it."""
    from tz_ps_testing.supply_study import build_two_zone_network

    grid = build_two_zone_network()
    handle = grid.get_component_handle("Load", f"{STUDY_NODE} load")
    handle.set(p_set=STUDY_NODE_LOAD_MW)

    with_consumer = _add_the_consumer(grid)

    kept = _read_value(with_consumer, "Load", f"{STUDY_NODE} load", "p_set")
    assert isinstance(kept, np.ndarray)
    assert list(kept) == [STUDY_NODE_LOAD_MW - STUDY_CONSUMER_LOAD_MW] * STUDY_HOURS


def test_a_generator_whose_cost_is_a_curve_is_refused_not_read_as_zero(grid: Network) -> None:
    """find_value answers None for a curve, so a default would write a free generator."""
    grid.get_component_handle("Generator", f"{STUDY_NODE} onwind").set_curve(
        capital_cost={0.0: 900.0, 100.0: 1200.0}
    )

    with pytest.raises(TimeVaryingCostError) as refusal:
        _add_the_consumer(grid)

    assert "capital_cost" in str(refusal.value)


def test_a_refused_consumer_leaves_the_nodes_load_as_it_was(grid: Network) -> None:
    """The constraints are built before any write, so a refusal there changes nothing. The
    cap over no contracted generator is a refusal that happens after the plan is read."""
    before = np.asarray(_read_value(grid, "Load", f"{STUDY_NODE} load", "p_set"))

    with pytest.raises(NoContractedGeneratorError):
        _add_the_consumer(grid, technologies=[Technology.BATTERY], contracted_cap_mw=20.0)

    after = np.asarray(_read_value(grid, "Load", f"{STUDY_NODE} load", "p_set"))
    assert np.array_equal(after, before)


def test_a_contracted_cap_keeps_every_digit_it_was_given(grid: Network) -> None:
    with_consumer = _add_the_consumer(grid, contracted_cap_mw=1.23456789)

    (cap,) = [
        constraint
        for constraint in with_consumer.constraints
        if constraint.name.endswith("contracted cap")
    ]

    assert "1.23456789" in cap.expression


def test_a_contracted_cap_with_no_generator_is_refused(grid: Network) -> None:
    """An empty name list is a syntax error in the expression grammar."""
    with pytest.raises(NoContractedGeneratorError) as refusal:
        _add_the_consumer(grid, technologies=[Technology.BATTERY], contracted_cap_mw=20.0)

    assert "contracted_cap_mw" in str(refusal.value)
