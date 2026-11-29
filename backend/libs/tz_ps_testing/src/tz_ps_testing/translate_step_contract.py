"""What every framework's translate step must do with content it cannot model.

The class name does not start with ``Test``, so pytest collects nothing here. A
framework's suite subclasses it and overrides the ``framework`` and ``refused_networks``
fixtures.

An import reports a refusal to the user through its problems, and only these two errors
carry them.

**The claim is bounded by the networks each framework names.** This checks the content a
subclass feeds, not every file a framework can be given: a bare raise no fixture reaches
stays untyped, and the import then answers that text with no problems. Widen a
framework's fixtures to widen the claim.
"""

from __future__ import annotations

from typing import Any

import pytest
from tz_ps_models import InvalidNetworkFileError, InvalidNetworkValuesError
from tz_ps_models.framework import Framework

TYPED_TRANSLATE_ERRORS = (InvalidNetworkFileError, InvalidNetworkValuesError)


def _find_refusal(framework: Framework, network: Any) -> Exception | None:
    try:
        framework.import_network(network)
    except Exception as refusal:
        return refusal
    return None


class TranslateStepContract:
    @pytest.fixture()
    def framework(self) -> Framework:
        raise NotImplementedError("override this fixture with the framework under test")

    @pytest.fixture()
    def refused_networks(self) -> dict[str, Any]:
        """One framework-native network for each way the translate step refuses one, keyed
        by what is wrong with it."""
        raise NotImplementedError("override this fixture with the networks under test")

    def test_the_framework_names_a_network_it_refuses(
        self, refused_networks: dict[str, Any]
    ) -> None:
        assert refused_networks

    def test_each_refused_network_raises_a_typed_error(
        self, framework: Framework, refused_networks: dict[str, Any]
    ) -> None:
        for what_is_wrong, network in refused_networks.items():
            refusal = _find_refusal(framework, network)
            assert isinstance(refusal, TYPED_TRANSLATE_ERRORS), f"{what_is_wrong}: {refusal!r}"
