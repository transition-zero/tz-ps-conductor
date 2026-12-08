from __future__ import annotations

from tz_ps_http import routes, schemas
from tz_ps_models import Aggregate, OverTime, PanelQuery, build_value_query, query_body
from tz_ps_models.grouped_values import FilterMatch


def test_a_panel_and_a_request_with_the_same_values_build_equal_value_queries() -> None:
    window = query_body.TimeWindow(offset=24, limit=168, bucket_starts=[24, 48, 96])
    limits = {"carrier": query_body.GroupLimit(count=25, other=True)}
    value_filter = query_body.ValueFilter(
        component_type="Generator",
        match=FilterMatch.ANY,
        conditions=[
            query_body.FilterCondition(
                key="bus.country",
                operator=query_body.FilterConditionOperator.NOT_IN,
                values=["FR", None],
            ),
            query_body.FilterCondition(
                key="p_nom",
                operator=query_body.FilterConditionOperator.GREATER_EQUAL,
                values=["100"],
            ),
        ],
    )
    panel = PanelQuery(
        component_type="Generator",
        expression="Generator.p",
        group_by=["time", "carrier"],
        aggregate=Aggregate.SUM,
        over_time=OverTime.MEAN,
        time=window,
        limits=limits,
        split_by_sign=True,
        filter=value_filter,
    )
    request = schemas.ValueQuery(
        expression="Generator.p",
        group_by=["time", "carrier"],
        aggregate=Aggregate.SUM,
        over_time=OverTime.MEAN,
        time=window,
        limits=limits,
        split_by_sign=True,
        filter=value_filter,
    )

    assert build_value_query(panel) == routes._build_value_query(request)  # noqa: SLF001


def test_a_panel_and_a_request_with_only_the_defaults_build_equal_value_queries() -> None:
    panel = PanelQuery(component_type="Load", expression="Load.p_set")
    request = schemas.ValueQuery(expression="Load.p_set")

    assert build_value_query(panel) == routes._build_value_query(request)  # noqa: SLF001


def test_a_panel_and_a_request_with_formulas_side_by_side_build_equal_value_queries() -> None:
    formulas = ["Generator.p", "Load.p"]
    panel = PanelQuery(expressions=formulas)
    request = schemas.ValueQuery(expressions=formulas)

    assert build_value_query(panel) == routes._build_value_query(request)  # noqa: SLF001
