import pytest
from tz_ps_models.attribute_names import MemberName, build_member_name, find_member_name


def test_a_member_name_reads_as_its_family_and_its_coordinates() -> None:
    assert find_member_name("marginal_cost[scenario=high]") == MemberName(
        "marginal_cost", (("scenario", "high"),)
    )


def test_a_member_name_holds_one_coordinate_for_each_dimension() -> None:
    assert find_member_name("p_max_pu[period=2030,scenario=low]") == MemberName(
        "p_max_pu", (("period", "2030"), ("scenario", "low"))
    )


@pytest.mark.parametrize(
    "name",
    [
        "marginal_cost",
        "marginal_cost[]",
        "marginal_cost[scenario]",
        "marginal_cost[scenario=]",
        "marginal_cost[=high]",
        "marginal_cost[scenario=high",
        "marginal_cost[scenario=high]x",
        "marginal_cost[scenario=a=b]",
        "marginal_cost[scenario=a b]",
        "marginal_cost[scenario=high,scenario=low]",
        "[scenario=high]",
        "2cost[scenario=high]",
        "marginal_cost[2x=high]",
        "marginal_cost[scenario=high]\n",
    ],
)
def test_a_name_of_any_other_form_is_not_a_member_name(name: str) -> None:
    assert find_member_name(name) is None


def test_a_member_name_is_built_with_its_dimensions_in_alphabetical_order() -> None:
    built = build_member_name("p_max_pu", {"scenario": "low", "period": "2030"})

    assert built == "p_max_pu[period=2030,scenario=low]"


def test_a_built_member_name_reads_back_as_what_it_was_built_from() -> None:
    built = build_member_name("efficiency2", {"scenario": "high"})

    assert find_member_name(built) == MemberName("efficiency2", (("scenario", "high"),))
