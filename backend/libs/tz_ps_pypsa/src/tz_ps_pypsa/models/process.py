# GENERATED FILE -- DO NOT EDIT.
# Projected from the component registry by backend/ci_scripts/generate_pydantic_models.py.
# Registry source: PyPSA/PyPSA v1.4.0
# Registry hash: sha256:bbebc6ec0f6d96aaeed32f078fb0bdfc4d51d37f7ee4c4e6dfcf9f99ace20730
# Regenerate with `make models`; CI runs `make models-check`.

"""Process component model (input fields only)."""

import re
from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING, Any, ClassVar, Literal, NoReturn

from pydantic import ConfigDict, Field, TypeAdapter, ValidationError, model_validator
from pydantic_core import InitErrorDetails, PydanticCustomError
from tz_ps_models import ComponentModel, ExtendedFloat
from tz_ps_models.values import CurvePoints, MetadataValue


class Process(ComponentModel):
    """Process write model; exact validation happens server-side against the registry."""

    model_config = ConfigDict(extra="allow", validate_assignment=True)

    url_token: ClassVar[str] = "processes"

    series_fields: ClassVar[frozenset[str]] = frozenset(
        {
            "marginal_cost",
            "marginal_cost_quadratic",
            "p_max_pu",
            "p_min_pu",
            "p_set",
            "ramp_limit_down",
            "ramp_limit_up",
            "rate0",
            "rate1",
            "shut_down_cost",
            "stand_by_cost",
            "start_up_cost",
        }
    )

    curve_fields: ClassVar[frozenset[str]] = frozenset(
        {"capital_cost", "marginal_cost", "rate0", "rate1"}
    )

    curve_scaled_by: ClassVar[Mapping[str, str]] = {
        "marginal_cost": "p_nom",
        "rate0": "p_nom",
        "rate1": "p_nom",
    }

    curve_one_sign: ClassVar[frozenset[str]] = frozenset({"rate0", "rate1"})

    name: str = Field(
        description="Unique name",
    )
    component_type: Literal["Process"] = "Process"
    bus0: str = Field(
        description="Name of first bus to which process is attached.",
    )
    bus1: str = Field(
        description=(
            "Name of second bus to which process is attached. Further buses (`bus2`, "
            "`bus3`, etc.) are automatically expanded as needed."
        ),
    )
    type: str | None = Field(
        default=None,
        description="Placeholder for process type. Not implemented.",
    )
    carrier: str | None = Field(
        default=None,
        description=(
            "Carrier of the process describing its technology (e.g. gas boiler, "
            "electrolyser, HVDC process)."
        ),
    )
    rate0: float | Sequence[ExtendedFloat] | CurvePoints | None = Field(
        default=None,
        description=(
            "Rate of energy transfer at `bus0` relative to internal power `p`. Can be "
            "time-dependent (e.g. to represent temperature-dependent heat pump COP). "
            "`Rate`s for further buses (e.g. `bus2`, `bus3`, etc.) are automatically "
            "expanded as needed (e.g. `rate2`, `rate3`, etc.). A static scalar, or a "
            "per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": -1},
    )
    rate1: float | Sequence[ExtendedFloat] | CurvePoints | None = Field(
        default=None,
        description=(
            "Rate of energy transfer at `bus1` relative to internal power `p`. Can be "
            "time-dependent (e.g. to represent temperature-dependent heat pump COP). "
            "`Rate`s for further buses (e.g. `bus2`, `bus3`, etc.) are automatically "
            "expanded as needed (e.g. `rate2`, `rate3`, etc.). A static scalar, or a "
            "per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": 1},
    )
    active: bool | None = Field(
        default=None,
        description="Whether to consider the component in basic functionality or not",
        json_schema_extra={"registry_default": True},
    )
    build_year: int | None = Field(
        default=None,
        description="Build year",
        json_schema_extra={"registry_default": 0},
    )
    lifetime: ExtendedFloat | None = Field(
        default=None,
        description="Lifetime",
        json_schema_extra={"registry_default": "Infinity"},
    )
    p_nom: float | None = Field(
        default=None,
        description=(
            "Limit of internal power `p` which can pass through process (in units of "
            "`p`, which equals the flow at any bus whose `rate` is set to \u00b11; with "
            "the default `rate0=-1` this is the flow at `bus0`). Ignored if "
            "`p_nom_extendable=True`."
        ),
        json_schema_extra={"registry_default": 0},
    )
    p_nom_mod: float | None = Field(
        default=None,
        description="Unit size of process module (e.g. fixed blocks of 100 MW).",
        json_schema_extra={"registry_default": 0},
    )
    p_nom_extendable: bool | None = Field(
        default=None,
        description="Switch to allow capacity `p_nom` to be extended.",
        json_schema_extra={"registry_default": False},
    )
    p_nom_min: float | None = Field(
        default=None,
        description="If `p_nom_extendable=True`, set its minimum value.",
        json_schema_extra={"registry_default": 0},
    )
    p_nom_max: ExtendedFloat | None = Field(
        default=None,
        description="If `p_nom_extendable=True`, set its maximum value.",
        json_schema_extra={"registry_default": "Infinity"},
    )
    p_nom_set: float | None = Field(
        default=None,
        description="If `p_nom` is extendable in optimization, set its value.",
    )
    p_set: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "The dispatch set point for `p0` of the process (for optimisation and "
            "power flow). A static scalar, or a per-timestep series with one value "
            "per timestep."
        ),
    )
    p_init: float | None = Field(
        default=None,
        description=(
            "Active power used as a starting point for limiting the ramp in the very "
            "first snapshot (for optimisation)"
        ),
    )
    p_min_pu: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Minimal dispatch per unit of `p_nom` for the process. Can also be "
            "negative. A static scalar, or a per-timestep series with one value per "
            "timestep."
        ),
        json_schema_extra={"registry_default": 0.0},
    )
    p_max_pu: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Maximal dispatch per unit of `p_nom` for the process. Can also be "
            "negative. A static scalar, or a per-timestep series with one value per "
            "timestep."
        ),
        json_schema_extra={"registry_default": 1.0},
    )
    capital_cost: float | CurvePoints | None = Field(
        default=None,
        description=(
            "Fixed period costs of extending `p_nom` by 1 MW (unit of internal power "
            "`p`, e.g. annuitized investment costs). Used directly unless "
            "`overnight_cost` is specified. Any `length` factor must already be "
            "included."
        ),
        json_schema_extra={"registry_default": 0},
    )
    overnight_cost: ExtendedFloat | None = Field(
        default=None,
        description=(
            "Overnight (upfront) investment cost per MW (unit of internal power `p`). "
            "If specified, PyPSA calculates annuity using `discount_rate` and "
            "`lifetime`. Takes precedence over `capital_cost`."
        ),
        json_schema_extra={"registry_default": "NaN"},
    )
    discount_rate: ExtendedFloat | None = Field(
        default=None,
        description=(
            "Discount rate for annuity calculation when using `overnight_cost`. "
            "Supports 0% rate (simple depreciation)."
        ),
        json_schema_extra={"registry_default": "NaN"},
    )
    fom_cost: float | None = Field(
        default=None,
        description=(
            "Fixed period operation and maintenance costs per MW (unit of internal "
            "power `p`), added to annuitized investment cost."
        ),
        json_schema_extra={"registry_default": 0},
    )
    marginal_cost: float | Sequence[ExtendedFloat] | CurvePoints | None = Field(
        default=None,
        description=(
            "Marginal cost of 1 MWh of internal power `p` (e.g. including variable "
            "operation and maintenance costs of an electrolyser but excluding "
            "electricity costs). Equals the cost per MWh at `bus0` when `rate0=-1`. A "
            "static scalar, or a per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": 0.0},
    )
    marginal_cost_quadratic: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Quadratic marginal cost for 1 MWh of internal power `p`. A static "
            "scalar, or a per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": 0.0},
    )
    stand_by_cost: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Stand-by cost for operating the process. This cost is incurred whenever "
            "the status is 1 (including when dispatch decision is zero). A static "
            "scalar, or a per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": 0.0},
    )
    length: float | None = Field(
        default=None,
        description=(
            "Length of the process. Useful for calculating `capital_cost` for HVDC connections."
        ),
        json_schema_extra={"registry_default": 0},
    )
    terrain_factor: float | None = Field(
        default=None,
        description="Terrain factor for increasing `capital_cost` calculated from `length`.",
        json_schema_extra={"registry_default": 1},
    )
    committable: bool | None = Field(
        default=None,
        description="Apply unit commitment constraints.",
        json_schema_extra={"registry_default": False},
    )
    start_up_cost: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Cost to start up the process. Only used if `committable=True`. A static "
            "scalar, or a per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": 0},
    )
    shut_down_cost: float | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Cost to shut down the process. Only used if `committable=True`. A static "
            "scalar, or a per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": 0},
    )
    min_up_time: int | None = Field(
        default=None,
        description=(
            "Minimum number of snapshots for status to be 1.  Only used if "
            "`committable=True`. Does not consider snapshot weightings."
        ),
        json_schema_extra={"registry_default": 0},
    )
    min_down_time: int | None = Field(
        default=None,
        description=(
            "Minimum number of snapshots for status to be 0.  Only used if "
            "`committable=True`. Does not consider snapshot weightings."
        ),
        json_schema_extra={"registry_default": 0},
    )
    up_time_before: int | None = Field(
        default=None,
        description=(
            "Number of snapshots that the process was online before the first "
            "optimized snapshot. Replaced by the solved status if earlier snapshots "
            "were already optimized. Only used if `committable=True`. Does not "
            "consider snapshot weightings."
        ),
        json_schema_extra={"registry_default": 1},
    )
    down_time_before: int | None = Field(
        default=None,
        description=(
            "Number of snapshots that the process was offline before the first "
            "optimized snapshot. Replaced by the solved status if earlier snapshots "
            "were already optimized. Takes precedence over `up_time_before` if "
            "positive. Only used if `committable=True`. Does not consider snapshot "
            "weightings."
        ),
        json_schema_extra={"registry_default": 0},
    )
    ramp_limit_up: ExtendedFloat | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Maximum increase from one snapshot to the next, per unit of `p_nom`. "
            "Ignored if NaN. Does not consider snapshot weightings. A static scalar, "
            "or a per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": "NaN"},
    )
    ramp_limit_down: ExtendedFloat | Sequence[ExtendedFloat] | None = Field(
        default=None,
        description=(
            "Maximum decrease from one snapshot to the next, per unit of `p_nom`. "
            "Ignored if NaN. Does not consider snapshot weightings. A static scalar, "
            "or a per-timestep series with one value per timestep."
        ),
        json_schema_extra={"registry_default": "NaN"},
    )
    ramp_limit_start_up: ExtendedFloat | None = Field(
        default=None,
        description=(
            "Maximum increase at start up, per unit of `p_nom`. Only used if "
            "`committable=True`. Ignored if NaN."
        ),
        json_schema_extra={"registry_default": "NaN"},
    )
    ramp_limit_shut_down: ExtendedFloat | None = Field(
        default=None,
        description=(
            "Maximum decrease at shut down, per unit of `p_nom`. Only used if "
            "`committable=True`. Ignored if NaN."
        ),
        json_schema_extra={"registry_default": "NaN"},
    )
    maintainable: bool | None = Field(
        default=None,
        description="Apply maintenance scheduling constraints.",
        json_schema_extra={"registry_default": False},
    )
    maintenance_duration: float | None = Field(
        default=None,
        description=(
            "Elapsed time per maintenance event. Each event covers consecutive "
            "snapshots whose weightings sum to at least this value. Only if "
            "`maintainable=True`."
        ),
        json_schema_extra={"registry_default": 0},
    )
    maintenance_pu: float | None = Field(
        default=None,
        description=(
            "Fraction of capacity unavailable during maintenance (0-1). Only if "
            "`maintainable=True`."
        ),
        json_schema_extra={"registry_default": 1.0},
    )
    maintenance_events: int | None = Field(
        default=None,
        description=(
            "Number of required maintenance events per optimization horizon. Only if "
            "`maintainable=True`."
        ),
        json_schema_extra={"registry_default": 1},
    )
    delay0: int | None = Field(
        default=None,
        description=(
            "Delay of energy delivery to `bus0` in units of "
            "`n.snapshot_weightings.generators`. Energy withdrawn at snapshot `t` "
            "arrives at the first snapshot whose cumulative generator weighting start "
            "is at least `delay0` units later. Auto-expanded as `delay2`, `delay3`, "
            "etc. for additional ports."
        ),
        json_schema_extra={"registry_default": 0},
    )
    cyclic_delay0: bool | None = Field(
        default=None,
        description=(
            "Whether delayed energy wraps cyclically from end to start of the "
            "optimization period. If False, energy is lost at the tail and first "
            "snapshots receive nothing from delayed processes. Auto-expanded as "
            "`cyclic_delay2`, `cyclic_delay3`, etc. for additional ports."
        ),
        json_schema_extra={"registry_default": True},
    )
    delay1: int | None = Field(
        default=None,
        description=(
            "Delay of energy delivery to `bus1` in units of "
            "`n.snapshot_weightings.generators`. Energy withdrawn at snapshot `t` "
            "arrives at the first snapshot whose cumulative generator weighting start "
            "is at least `delay1` units later. Auto-expanded as `delay2`, `delay3`, "
            "etc. for additional ports."
        ),
        json_schema_extra={"registry_default": 0},
    )
    cyclic_delay1: bool | None = Field(
        default=None,
        description=(
            "Whether delayed energy wraps cyclically from end to start of the "
            "optimization period. If False, energy is lost at the tail and first "
            "snapshots receive nothing from delayed processes. Auto-expanded as "
            "`cyclic_delay2`, `cyclic_delay3`, etc. for additional ports."
        ),
        json_schema_extra={"registry_default": True},
    )

    if TYPE_CHECKING:

        def __init__(
            self,
            *,
            name: str,
            component_type: Literal["Process"] = ...,
            bus0: str,
            bus1: str,
            type: str | None = ...,
            carrier: str | None = ...,
            rate0: float | Sequence[ExtendedFloat] | CurvePoints | None = ...,
            rate1: float | Sequence[ExtendedFloat] | CurvePoints | None = ...,
            active: bool | None = ...,
            build_year: int | None = ...,
            lifetime: ExtendedFloat | None = ...,
            p_nom: float | None = ...,
            p_nom_mod: float | None = ...,
            p_nom_extendable: bool | None = ...,
            p_nom_min: float | None = ...,
            p_nom_max: ExtendedFloat | None = ...,
            p_nom_set: float | None = ...,
            p_set: float | Sequence[ExtendedFloat] | None = ...,
            p_init: float | None = ...,
            p_min_pu: float | Sequence[ExtendedFloat] | None = ...,
            p_max_pu: float | Sequence[ExtendedFloat] | None = ...,
            capital_cost: float | CurvePoints | None = ...,
            overnight_cost: ExtendedFloat | None = ...,
            discount_rate: ExtendedFloat | None = ...,
            fom_cost: float | None = ...,
            marginal_cost: float | Sequence[ExtendedFloat] | CurvePoints | None = ...,
            marginal_cost_quadratic: float | Sequence[ExtendedFloat] | None = ...,
            stand_by_cost: float | Sequence[ExtendedFloat] | None = ...,
            length: float | None = ...,
            terrain_factor: float | None = ...,
            committable: bool | None = ...,
            start_up_cost: float | Sequence[ExtendedFloat] | None = ...,
            shut_down_cost: float | Sequence[ExtendedFloat] | None = ...,
            min_up_time: int | None = ...,
            min_down_time: int | None = ...,
            up_time_before: int | None = ...,
            down_time_before: int | None = ...,
            ramp_limit_up: ExtendedFloat | Sequence[ExtendedFloat] | None = ...,
            ramp_limit_down: ExtendedFloat | Sequence[ExtendedFloat] | None = ...,
            ramp_limit_start_up: ExtendedFloat | None = ...,
            ramp_limit_shut_down: ExtendedFloat | None = ...,
            maintainable: bool | None = ...,
            maintenance_duration: float | None = ...,
            maintenance_pu: float | None = ...,
            maintenance_events: int | None = ...,
            delay0: int | None = ...,
            cyclic_delay0: bool | None = ...,
            delay1: int | None = ...,
            cyclic_delay1: bool | None = ...,
            unmapped: dict[str, MetadataValue] = ...,
            **kwargs: Any,
        ) -> None: ...

    _PORT_ATTRIBUTE: ClassVar[re.Pattern[str]] = re.compile(
        "^(?P<family>cyclic_delay|delay|rate|bus)(?:[2-9]|[1-9]\\d+)$"
    )
    _PORT_BASE: ClassVar[dict[str, str]] = {
        "bus": "bus1",
        "delay": "delay1",
        "cyclic_delay": "cyclic_delay1",
        "rate": "rate1",
    }
    _PORT_ADAPTER: ClassVar[dict[str, TypeAdapter[Any]]] = {}

    @classmethod
    def _build_port_adapter(cls, family: str) -> TypeAdapter[Any]:
        # Built once per family: validate_assignment re-runs the check on every
        # write, and building a TypeAdapter compiles a core schema each time.
        if family not in cls._PORT_ADAPTER:
            base = cls.model_fields[cls._PORT_BASE[family]]
            cls._PORT_ADAPTER[family] = TypeAdapter(base.annotation)
        return cls._PORT_ADAPTER[family]

    @classmethod
    def can_hold_series(cls, name: str) -> bool:
        """A port attribute is series-capable exactly when its base is.

        PyPSA expands the coefficient into the dynamic attributes, so a
        time-varying efficiency2 is as valid as a time-varying efficiency - and
        no fixed set can name it, since the family is unbounded.
        """
        if super().can_hold_series(name):
            return True
        match = cls._PORT_ATTRIBUTE.match(name)
        return match is not None and super().can_hold_series(cls._PORT_BASE[match.group("family")])

    @classmethod
    def can_hold_attribute(cls, name: str) -> bool:
        return super().can_hold_attribute(name) or cls._PORT_ATTRIBUTE.match(name) is not None

    @classmethod
    def _normalise_curve_base(cls, name: str) -> str:
        """PyPSA folds a suffixed name onto the attribute it expands from to find
        that curve's rules, so efficiency2 is governed by efficiency wherever
        efficiency is. The family is unbounded, so no fixed set can name it.
        """
        match = cls._PORT_ATTRIBUTE.match(name)
        if match is None:
            return name
        return cls._PORT_BASE[match.group("family")]

    def _raise_attribute_errors(self, errors: list[InitErrorDetails]) -> NoReturn:
        """Raise with one error per attribute, each carrying its own location.

        A model validator's own raise reports the model, not the field, so a caller
        would be told the body is wrong and left to read the name out of the prose.
        """
        raise ValidationError.from_exception_data(type(self).__name__, errors)

    def _validate_each_port_attribute(self) -> None:
        extras = self.__pydantic_extra__
        if not extras:
            return
        admitted: dict[str, str] = {}
        stray: list[str] = []
        for name in extras:
            match = self._PORT_ATTRIBUTE.match(name)
            if match is None:
                stray.append(name)
            else:
                admitted[name] = match.group("family")
        if stray:
            # validate_assignment re-runs this after the write, so a refused
            # value is already on the model. Left there it reaches the wire, and
            # every later assignment fails again on the same stale name.
            refused = {name: extras[name] for name in sorted(stray)}
            for name in stray:
                del extras[name]
            self._raise_attribute_errors(
                [
                    InitErrorDetails(
                        type=PydanticCustomError(
                            "extra_forbidden", "Extra inputs are not permitted"
                        ),
                        loc=(name,),
                        input=value,
                    )
                    for name, value in refused.items()
                ]
            )
        for name, family in admitted.items():
            try:
                extras[name] = self._build_port_adapter(family).validate_python(extras[name])
            except ValidationError as invalid:
                # A standalone adapter reports its own location, so without this
                # the caller is told the value is wrong and never which field.
                refused_value = extras[name]
                del extras[name]
                self._raise_attribute_errors(
                    [
                        InitErrorDetails(
                            type=PydanticCustomError(
                                "port_attribute_type",
                                "expands {base} and must match it: {reason}",
                                {
                                    "base": self._PORT_BASE[family],
                                    "reason": invalid.errors()[0]["msg"],
                                },
                            ),
                            loc=(name,),
                            input=refused_value,
                        )
                    ]
                )

    @model_validator(mode="after")
    def _validate_port_attributes(self) -> "Process":
        """PyPSA grows these per network instance, so they cannot be fields.

        A matched attribute is coerced against the field it expands, so a port
        bus is a name and a port coefficient a number, as their bases are.
        """
        self._validate_each_port_attribute()
        return self

    def model_copy(
        self, *, update: Mapping[str, Any] | None = None, deep: bool = False
    ) -> "Process":
        """Pydantic applies no validation to ``update``, and extras are allowed
        here, so an undeclared name would otherwise reach the wire and fail only
        when something later tried to load it back.
        """
        # Annotated because the base returns Any: it cannot name the subclass it
        # is copying, and mypy refuses to return an Any from a concrete type.
        copied: Process = super().model_copy(update=update, deep=deep)
        copied._validate_each_port_attribute()
        return copied
