import tz_ps_models
from tz_ps_models import parameter


def test_value_kind_is_exported_from_the_package_root() -> None:
    from tz_ps_models import ValueKind

    assert ValueKind is parameter.ValueKind
    assert "ValueKind" in tz_ps_models.__all__
