from __future__ import annotations

from tz_ps_models import Aggregate, Figure

_MEGAWATT = "MW"
_MEGAWATT_HOUR = "MWh"
_PER_UNIT = "p.u."
_TONNE = "t"

_CARRIER = "carrier"

_EMISSIONS = (
    "where(Generator.efficiency > 0, "
    "supply(Generator) / Generator.efficiency * Generator.carrier.co2_emissions)"
)

FIGURES = (
    Figure(
        name="co2_emissions",
        expression=f"sum({_EMISSIONS})",
        unit=_TONNE,
        is_result_figure=True,
    ),
    Figure(
        name="curtailment",
        expression="sum(curtailment(Generator))",
        unit=_MEGAWATT_HOUR,
        is_result_figure=True,
    ),
    Figure(
        name="peak_line_loading",
        expression="max(where(Line.s_nom_opt > 0, abs(Line.p0) / Line.s_nom_opt))",
        unit=_PER_UNIT,
        is_result_figure=True,
    ),
    Figure(
        name="installed_generator_capacity_by_carrier",
        expression="Generator.p_nom",
        unit=_MEGAWATT,
        is_result_figure=False,
        group_by=_CARRIER,
        aggregate=Aggregate.SUM,
    ),
    Figure(
        name="installed_storage_capacity_by_carrier",
        expression="StorageUnit.p_nom",
        unit=_MEGAWATT,
        is_result_figure=False,
        group_by=_CARRIER,
        aggregate=Aggregate.SUM,
    ),
)
