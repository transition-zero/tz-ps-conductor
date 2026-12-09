from typing import Any

import pytest
from tz_ps_models import ComponentModel, Framework, NetworkModel
from tz_ps_models.errors import InvalidSnapshotWeightingsError
from tz_ps_models.snapshot_weightings import build_kept_snapshot_weightings

_TIMESTEPS = ("t0", "t1", "t2", "t3")


@pytest.fixture(autouse=True)
def clear_framework_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("tz_ps_models.framework._frameworks", {})


class _WeightedFramework(Framework):
    def __init__(
        self,
        name: str,
        weighting_names: tuple[str, ...],
        money_weighting_name: str | None = None,
        *,
        refuses_zero: bool = True,
        part_year_cost: str | None = "building_cost",
    ) -> None:
        self._name = name
        self._weighting_names = weighting_names
        self._money_weighting_name = money_weighting_name
        self._refuses_zero = refuses_zero
        self._part_year_cost = part_year_cost

    @property
    def name(self) -> str:
        return self._name

    @property
    def snapshot_weighting_names(self) -> tuple[str, ...]:
        return self._weighting_names

    @property
    def money_weighting_name(self) -> str | None:
        return self._money_weighting_name

    @property
    def is_zero_money_weighting_refused(self) -> bool:
        return self._refuses_zero

    @property
    def part_year_cost_attribute(self) -> str | None:
        return self._part_year_cost

    def build_component(self, data: dict[str, Any]) -> ComponentModel:
        return ComponentModel(**data)

    def import_network(self, network: Any, *, name: str | None = None) -> NetworkModel:
        raise NotImplementedError


def _build_network(framework_name: str = "Weighted") -> NetworkModel:
    Framework.register(
        _WeightedFramework("Weighted", ("objective", "generators", "stores"), "objective")
    )
    Framework.register(_WeightedFramework("Unweighted", ()))
    return NetworkModel(name="n", framework_name=framework_name, timesteps=_TIMESTEPS)


def test_a_new_network_weighs_each_snapshot_1_under_every_name_its_framework_declares() -> None:
    network = _build_network()

    assert network.build_snapshot_weightings() == {
        "objective": (1.0,) * 4,
        "generators": (1.0,) * 4,
        "stores": (1.0,) * 4,
    }


def test_a_weighting_left_out_of_a_set_is_1_and_is_not_stored() -> None:
    # Arrange
    network = _build_network()
    network.set_snapshot_weightings({"objective": [3, 3, 3, 3], "generators": [3, 3, 3, 3]})

    # Act
    network.set_snapshot_weightings({"objective": [2, 0, 2, 2], "stores": [1, 1, 1, 1]})

    # Assert
    assert network.snapshot_weightings == {"objective": (2.0, 0.0, 2.0, 2.0)}
    assert network.build_snapshot_weightings()["generators"] == (1.0,) * 4


def test_a_network_dump_holds_no_weightings_while_every_one_is_1() -> None:
    network = _build_network()

    assert "snapshot_weightings" not in network.model_dump(mode="json")


def test_a_stored_weighting_survives_a_dump_and_a_load() -> None:
    # Arrange
    network = _build_network()
    network.set_snapshot_weightings({"objective": [3, 3, 3, 3]})

    # Act
    loaded = NetworkModel.model_validate(network.model_dump(mode="json"))

    # Assert
    assert loaded.snapshot_weightings == {"objective": (3.0,) * 4}
    assert loaded == network


def test_two_networks_that_differ_only_in_a_weighting_differ() -> None:
    weighted = _build_network()
    weighted.set_snapshot_weightings({"objective": [3, 3, 3, 3]})

    assert weighted != _build_network()


@pytest.mark.parametrize(
    ("weightings", "location", "reason"),
    [
        ({"objective": [3, 3, 3]}, "objective", "the weighting has 3 values for 4 snapshots"),
        ({"objective": [3, -1, 3, 3]}, "objective[1]", "each weighting must be 0 or more"),
        (
            {"objective": [3, float("nan"), 3, 3]},
            "objective[1]",
            "each weighting must be a finite number",
        ),
        (
            {"objective": [3, float("inf"), 3, 3]},
            "objective[1]",
            "each weighting must be a finite number",
        ),
        (
            {"hours": [3, 3, 3, 3]},
            "hours",
            "a Weighted network's weightings are objective, generators and stores",
        ),
        ({"objective": ["x", 1, 1, 1]}, "objective[0]", "each weighting must be a number"),
        ({"objective": [3, None, 3, 3]}, "objective[1]", "each weighting must be a number"),
        ({"objective": None}, "objective", "the weighting must be a sequence of numbers"),
        ({"objective": "3333"}, "objective", "the weighting must be a sequence of numbers"),
    ],
)
def test_a_weighting_a_solve_cannot_use_is_refused_and_changes_nothing(
    weightings: dict[str, Any], location: str, reason: str
) -> None:
    # Arrange
    network = _build_network()

    # Act
    with pytest.raises(InvalidSnapshotWeightingsError) as refused:
        network.set_snapshot_weightings(weightings)

    # Assert
    assert [(problem.location, problem.message) for problem in refused.value.problems] == [
        (location, reason)
    ]
    assert network.snapshot_weightings == {}


def test_a_framework_that_declares_no_weighting_takes_none() -> None:
    network = _build_network("Unweighted")

    with pytest.raises(InvalidSnapshotWeightingsError, match="has no snapshot weightings"):
        network.set_snapshot_weightings({"objective": [3, 3, 3, 3]})


def test_a_slice_keeps_the_weighting_of_each_kept_snapshot_and_drops_one_left_all_1() -> None:
    sliced = build_kept_snapshot_weightings(
        {"objective": (1.0, 2.0, 3.0, 4.0), "stores": (5.0, 1.0, 1.0, 1.0)}, (1, 3)
    )

    assert sliced == {"objective": (2.0, 4.0)}


def _build_investing_network(framework_name: str = "Weighted") -> NetworkModel:
    network = _build_network(framework_name)
    investing: dict[str, Any] = {
        "component_type": "Generator",
        "name": "gas",
        "building_cost": 800_000.0,
    }
    network.add_or_replace(ComponentModel(**investing))
    return network


def test_a_network_that_stands_for_less_than_a_year_and_invests_charges_part_of_a_year() -> None:
    # Arrange
    network = _build_investing_network()
    network.set_snapshot_weightings({"objective": [3, 3, 0, 1], "generators": [9, 9, 9, 9]})

    # Act
    found = network.find_part_year_investment()

    # Assert
    assert found is not None
    assert found.hours == 7.0
    assert found.message == "investment costs are charged for 7 of the year's 8760 hours"


def test_a_network_that_stands_for_a_whole_year_charges_a_whole_year() -> None:
    network = _build_investing_network()
    network.set_snapshot_weightings({"objective": [2190, 2190, 2190, 2190]})

    assert network.find_part_year_investment() is None


def test_a_year_at_five_minute_resolution_charges_a_whole_year() -> None:
    # Arrange
    # A twelfth written to 15 significant figures, as a file can hold it, sums to just
    # under 8760.
    count = 105_120
    network = _build_investing_network().model_copy(
        update={"timesteps": [f"t{index}" for index in range(count)]}
    )
    network.set_snapshot_weightings({"objective": [0.0833333333333333] * count})

    # Act
    found = network.find_part_year_investment()

    # Assert
    assert found is None


def test_a_network_with_no_investment_cost_charges_none() -> None:
    network = _build_network()
    network.add_or_replace(ComponentModel(component_type="Generator", name="gas"))

    assert network.find_part_year_investment() is None


def _is_zero_refused(network: NetworkModel) -> bool:
    try:
        network.validate_money_weighting()
    except InvalidSnapshotWeightingsError:
        return True
    return False


def test_a_framework_with_no_money_weighting_gets_no_money_rule() -> None:
    network = _build_investing_network("Unweighted")

    assert network.find_part_year_investment() is None
    assert not _is_zero_refused(network)


def test_the_money_rules_read_the_weighting_the_framework_names() -> None:
    # Arrange
    Framework.register(_WeightedFramework("Tolled", ("objective", "toll_hours"), "toll_hours"))
    network = _build_investing_network("Tolled")
    network.set_snapshot_weightings({"toll_hours": [3, 3, 0, 1], "objective": [9, 0, 9, 9]})

    # Act
    found = network.find_part_year_investment()
    with pytest.raises(InvalidSnapshotWeightingsError) as refused:
        network.validate_money_weighting()

    # Assert
    assert found is not None
    assert (found.hours, found.location) == (7.0, "snapshot_weightings.toll_hours")
    assert refused.value.problems == (
        (
            "toll_hours[2]",
            "the toll_hours weighting is 0 at snapshot t2, and a solve needs it above 0",
        ),
    )


@pytest.mark.parametrize(
    ("refuses_zero", "part_year_cost"), [(True, None), (False, "building_cost"), (False, None)]
)
def test_a_framework_gets_only_the_money_rules_it_declares(
    refuses_zero: bool, part_year_cost: str | None
) -> None:
    # Arrange
    network = _build_investing_network("Ruled")
    Framework.register(
        _WeightedFramework(
            "Ruled",
            ("objective",),
            "objective",
            refuses_zero=refuses_zero,
            part_year_cost=part_year_cost,
        )
    )
    network.set_snapshot_weightings({"objective": [0, 1, 1, 1]})

    # Act
    found = network.find_part_year_investment()

    # Assert
    assert _is_zero_refused(network) is refuses_zero
    assert (found is not None) is (part_year_cost is not None)


def test_a_network_of_an_unregistered_framework_gets_no_money_rule() -> None:
    # Arrange
    investing: dict[str, Any] = {"component_type": "Generator", "name": "g", "overnight_cost": 8.0}
    network = NetworkModel(
        name="n",
        framework_name="Unregistered",
        timesteps=_TIMESTEPS,
        snapshot_weightings={"objective": (0.0, 1.0, 1.0, 1.0)},
    )
    network.add_or_replace(ComponentModel(**investing))

    # Act
    found = network.find_part_year_investment()

    # Assert
    assert found is None
    assert not _is_zero_refused(network)


@pytest.mark.parametrize(
    "weightings",
    [{"objective": [3, "x", 3, 3]}, {"objective": None}, [3, 3, 3, 3]],
    ids=["a value that is not a number", "a weighting that is not a sequence", "not a mapping"],
)
def test_a_copy_given_weightings_that_are_not_numbers_raises_invalid_weightings(
    weightings: Any,
) -> None:
    network = _build_network()

    with pytest.raises(InvalidSnapshotWeightingsError):
        network.model_copy(update={"snapshot_weightings": weightings})


def test_a_zero_objective_at_more_than_20_snapshots_lists_20_and_counts_the_rest() -> None:
    # Arrange
    network = NetworkModel(
        name="n", framework_name="Weighted", timesteps=tuple(f"t{index}" for index in range(25))
    )
    Framework.register(_WeightedFramework("Weighted", ("objective",), "objective"))
    network.set_snapshot_weightings({"objective": [0] * 25})

    # Act
    with pytest.raises(InvalidSnapshotWeightingsError) as refused:
        network.validate_money_weighting()

    # Assert
    assert len(refused.value.problems) == 20
    assert str(refused.value).endswith("; and 5 more")
