from __future__ import annotations

from tz_ps_models import Inconsistency

import tz_ps_composer


def test_the_package_exports_the_element_type_of_an_invalid_network_values_error() -> None:
    assert "Inconsistency" in tz_ps_composer.__all__
    assert tz_ps_composer.Inconsistency is Inconsistency
