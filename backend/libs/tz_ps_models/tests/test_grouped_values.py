from __future__ import annotations

from tz_ps_models import (
    Aggregate,
    GroupLimit,
    PanelQuery,
    TimeWindow,
    build_value_query,
    query_body,
)


def test_a_panel_becomes_the_value_query_it_asks_for_with_no_page_conditions() -> None:
    panel = PanelQuery(
        component_type="Generator",
        expression="Generator.p",
        group_by=["time", "carrier"],
        aggregate=Aggregate.SUM,
        time=query_body.TimeWindow(offset=0, limit=168),
        limits={"carrier": query_body.GroupLimit(count=25, other=True)},
        split_by_sign=True,
    )

    query = build_value_query(panel)

    assert query.expression == "Generator.p"
    assert query.group_by == ("time", "carrier")
    assert query.time == TimeWindow(0, 168, None)
    assert query.limits == {"carrier": GroupLimit(25, True)}
    assert query.split_by_sign is True
    assert query.page_conditions == ()


def test_a_panel_with_no_window_asks_over_the_whole_period() -> None:
    query = build_value_query(PanelQuery(component_type="Load", expression="Load.p_set"))

    assert query.time == TimeWindow()
