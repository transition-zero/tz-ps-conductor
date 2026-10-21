from __future__ import annotations

from pathlib import Path

import tz_ps_sienna  # noqa: F401  (registers the framework, as discovery would)

from tz_ps_composer import Network


def test_rts_gmlc_validates_with_no_problem(rts_gmlc_document: Path) -> None:
    network = Network.load_network_file("Sienna", rts_gmlc_document)

    network.validate()
