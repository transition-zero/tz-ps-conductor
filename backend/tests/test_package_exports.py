from __future__ import annotations

from tz_ps_models import Inconsistency, InvalidNetworkValuesError

import tz_ps_composer
from tz_ps_composer.release import get_release


def test_the_package_exports_the_error_validate_raises_and_its_problem_type() -> None:
    assert tz_ps_composer.__all__.count("InvalidNetworkValuesError") == 1
    assert tz_ps_composer.__all__.count("Inconsistency") == 1
    assert tz_ps_composer.InvalidNetworkValuesError is InvalidNetworkValuesError
    assert tz_ps_composer.Inconsistency is Inconsistency


def test_the_package_version_is_the_version_the_app_serves() -> None:
    assert tz_ps_composer.__version__ == get_release().version
