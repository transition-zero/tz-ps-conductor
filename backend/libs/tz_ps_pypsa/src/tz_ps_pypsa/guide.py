from __future__ import annotations

from tz_ps_models import FrameworkGuide


def build_pypsa_guide(version: str) -> FrameworkGuide:
    docs = f"https://docs.pypsa.org/v{version}/"
    return FrameworkGuide(
        docs_url=docs,
        editing=(
            "A line's `type` is an edit under Line, while a LineType's own values, or a new "
            "LineType, are an edit under Show advanced types.",
            "A line `type` naming no LineType the network holds is one of PyPSA's standard "
            "types, which no table lists.",
            'When the user asks to "change the line type", ask which of the two they mean.',
        ),
        building=(
            f"For what each component means in PyPSA, see {docs}user-guide/components/ and "
            f"{docs}user-guide/design/.",
        ),
        solving=(
            "In PyPSA a bus's marginal price is the dual of its energy balance.",
            f"For what the objective and the prices mean, see "
            f"{docs}user-guide/optimization/objective/ and "
            f"{docs}user-guide/optimization/energy-balance/.",
        ),
        importing=(
            "Conductor does not yet solve PyPSA multi-investment-period models.",
            f"For how PyPSA writes a network to a file, see {docs}user-guide/import-export/.",
        ),
    )
