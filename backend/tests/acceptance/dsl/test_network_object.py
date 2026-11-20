import pytest

from tests.acceptance.dsl.network_object import _parse_edit


def test_a_sets_edit_with_a_clause_it_cannot_read_is_refused_by_name() -> None:
    with pytest.raises(ValueError, match="'the capital_cost curve to 0.0:0.0, 1.0:1.0'"):
        _parse_edit("sets the p_nom to 120 and the capital_cost curve to 0.0:0.0, 1.0:1.0")
