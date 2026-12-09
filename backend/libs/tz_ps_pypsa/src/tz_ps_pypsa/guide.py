from __future__ import annotations

from functools import cache

from tz_ps_models import FrameworkGuide


@cache
def build_pypsa_guide(version: str) -> FrameworkGuide:
    docs = f"https://docs.pypsa.org/v{version}/"
    return FrameworkGuide(
        docs_url=docs,
        notes={
            "building": (
                "PyPSA weighs each snapshot's costs, storage and emissions by its "
                "weightings, which are 1 unless set, so a snapshot of more or less than an "
                "hour needs weightings equal to its length in hours.",
                f"For what each component means in PyPSA, see {docs}user-guide/components/ and "
                f"{docs}user-guide/design/.",
            ),
            "solving": (
                "In PyPSA a bus's marginal price is the dual of its energy balance.",
                f"For what the objective and the prices mean, see "
                f"{docs}user-guide/optimization/objective/ and "
                f"{docs}user-guide/optimization/energy-balance/.",
            ),
            "importing": (
                f"For how PyPSA writes a network to a file, see {docs}user-guide/import-export/.",
            ),
        },
    )
