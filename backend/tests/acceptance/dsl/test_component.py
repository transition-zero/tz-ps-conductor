from tests.acceptance.dsl.component import parse_holdings


def test_holdings_split_at_each_attribute() -> None:
    # Act
    found = parse_holdings('base_tech "transmission", link_from "region1" and flow_cap_max 10')
    # Assert
    assert found == {"base_tech": "transmission", "link_from": "region1", "flow_cap_max": 10.0}


def test_a_series_holding_keeps_its_commas() -> None:
    # Act
    found = parse_holdings("flow_out_eff 0.1, 0.4, 0.5 and flow_cap_max 10")
    # Assert
    assert found == {"flow_out_eff": [0.1, 0.4, 0.5], "flow_cap_max": 10.0}


def test_a_curve_holding_keeps_its_commas() -> None:
    # Act
    found = parse_holdings("efficiency 0.0:0.0, 500.0:400.0")
    # Assert
    assert found == {"efficiency": {"0.0": 0.0, "500.0": 400.0}}


def test_a_quoted_holding_keeps_its_separators() -> None:
    # Act
    found = parse_holdings('name "north and south, east" and flow_cap_max 10')
    # Assert
    assert found == {"name": "north and south, east", "flow_cap_max": 10.0}
