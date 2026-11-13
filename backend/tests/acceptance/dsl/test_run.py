import pytest

from tests.acceptance.dsl.run import _parse_component


def test_a_component_of_a_type_the_dsl_does_not_know_is_refused_by_name() -> None:
    with pytest.raises(ValueError, match="'store \"battery\"' names no component"):
        _parse_component('store "battery"')
