"""The import of a PyPSA network that holds stochastic scenarios.

PyPSA holds such a network with a row of every static frame, and a column of every
dynamic frame, for each scenario of each component. Each scenario is imported as a
network of its own. The first is the network this pass answers, so its values are the
plain values, and every other scenario gives a member wherever its value differs.
"""

from __future__ import annotations

import logging
import threading
from collections.abc import Callable, Mapping, Sequence
from numbers import Real
from typing import Any, override

import numpy as np
import pandas as pd
from pydantic import ValidationError
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    ComponentType,
    DimensionLabel,
    InvalidNetworkFileError,
    LocatedMessage,
    NetworkDimension,
    NetworkFileWarning,
    NetworkModel,
    NetworkStatus,
)
from tz_ps_models.dimensions import (
    WEIGHT,
    DimensionProblem,
    build_label_key,
    list_dimension_problems,
)
from tz_ps_models.float_array import NON_FINITE_BY_SPELLING
from tz_ps_models.network_import import (
    IMPORT_WORDS_BEYOND_THE_CAP,
    KeptProblems,
    build_dimension_problems,
)
from tz_ps_models.parameter import Parameter, ValueKind, ValueType
from tz_ps_models.values import is_series_value

# Imported for their loggers, which must exist before the first scenario is read.
from tz_ps_pypsa import dynamics, results  # noqa: F401
from tz_ps_pypsa._constants import FRAMEWORK_NAME
from tz_ps_pypsa.scalar_values import is_scalar_equal
from tz_ps_pypsa.stochastic_scenarios import (
    DIMENSION_TYPES,
    SCENARIO,
    build_scenario_member_name,
)

logger = logging.getLogger(__name__)

_PACKAGE_LOGGERS = f"{__package__}."
# The key a reader's warning carries its place under, which that type keeps to itself.
_LOCATION = next(iter(NetworkFileWarning.build_log_extra(SCENARIO)))
_SCENARIO_LEVELS = 2
_NUMBERS = frozenset({ValueType.FLOAT, ValueType.INT})

_VALUE_BY_SCENARIO = "value-by-stochastic-scenario"
_CORRECT_THE_SCENARIOS = "Correct the stochastic scenarios in the file, then import it again."
_IS_NO_NUMBER = "only a number or a series can differ between stochastic scenarios"
_IS_NOT_DECLARED = (
    "PyPSA does not declare the attribute, so its value cannot differ between stochastic scenarios"
)
_MAKE_THE_VALUE_EQUAL = (
    "Give it one value in every stochastic scenario of the file, then import the file again."
)


def find_scenario_weights(pypsa_network: Any) -> pd.Series | None:
    """The weight of each stochastic scenario the network holds, in its own order, and
    None for a network that holds none."""
    weightings = getattr(pypsa_network, "scenario_weightings", None)
    if not isinstance(weightings, pd.DataFrame) or WEIGHT not in weightings.columns:
        return None
    return None if weightings.empty else weightings[WEIGHT]


def import_stochastic_network(
    pypsa_network: Any,
    weights: pd.Series,
    import_one_network: Callable[[Any], NetworkModel],
) -> NetworkModel:
    """Raises InvalidNetworkFileError for scenarios the network cannot hold, and for a
    value that differs between them where no member can hold it."""
    dimension = _build_dimension(weights)
    scenarios = list(zip(weights.index, dimension.labels, strict=True))
    kept = KeptProblems(IMPORT_WORDS_BEYOND_THE_CAP)
    with _EachWarningOnce():
        first_scenario, first_label = scenarios[0]
        model = import_one_network(_ScenarioView(pypsa_network, first_scenario))
        # Read before any member is set: a member the model gains is no value of the first
        # scenario, and the next scenario must not be compared with it.
        plain_inputs = _build_inputs_of_each_component(model)
        _set_results_as_members(model, model, first_label)
        for scenario, label in scenarios[1:]:
            held = _import_later_scenario(pypsa_network, scenario, label, import_one_network)
            kept.add(_set_members(model, held, label, plain_inputs))
            _set_results_as_members(model, held, label)
    problems = kept.list_problems()
    if problems:
        raise InvalidNetworkFileError(problems)
    model.dimensions = (dimension,)
    _log_the_source_of_the_plain_values(dimension)
    return model


def _build_dimension(weights: pd.Series) -> NetworkDimension:
    labels: list[DimensionLabel] = []
    numbers: list[float] = []
    refused: list[DimensionProblem] = []
    for position, (scenario, weight) in enumerate(weights.items()):
        name = str(scenario)
        key = build_label_key(name, {label.key for label in labels})
        try:
            labels.append(DimensionLabel(key=key, name=name))
        except ValidationError as failure:
            reason = failure.errors()[0]["msg"].removeprefix("Value error, ")
            refused.append(DimensionProblem(f"{SCENARIO}.labels[{position}].name", reason))
        try:
            numbers.append(float(weight))
        except (TypeError, ValueError):
            refused.append(
                DimensionProblem(
                    f"{SCENARIO}.data.{WEIGHT}",
                    f"the weight of the stochastic scenario {name!r} is {weight!r}, which is "
                    "not a number",
                )
            )
    if refused:
        raise InvalidNetworkFileError(build_dimension_problems(refused, _CORRECT_THE_SCENARIOS))
    dimension = NetworkDimension(name=SCENARIO, labels=tuple(labels), data={WEIGHT: tuple(numbers)})
    problems = list_dimension_problems(
        (dimension,), framework_name=FRAMEWORK_NAME, declared=DIMENSION_TYPES
    )
    if problems:
        raise InvalidNetworkFileError(build_dimension_problems(problems, _CORRECT_THE_SCENARIOS))
    return dimension


def _import_later_scenario(
    pypsa_network: Any,
    scenario: Any,
    label: DimensionLabel,
    import_one_network: Callable[[Any], NetworkModel],
) -> NetworkModel:
    try:
        return import_one_network(_ScenarioView(pypsa_network, scenario))
    except InvalidNetworkFileError as refused:
        # The first scenario read without these, so the place alone would point at a value
        # that looks right there.
        said = f"In the stochastic scenario {label.name!r}: "
        raise InvalidNetworkFileError(
            [
                problem.model_copy(update={"message": f"{said}{problem.message}"})
                for problem in refused.problems
            ],
            f"{said}{refused.detail}" if refused.detail else "",
        ) from refused


class _ScenarioView:
    """The network as one stochastic scenario holds it, read as a network with none."""

    def __init__(self, pypsa_network: Any, scenario: Any) -> None:
        self._network = pypsa_network
        self.components = tuple(
            _ScenarioGroup(group, scenario) for group in getattr(pypsa_network, "components", ())
        )
        self.scenario_weightings = pd.DataFrame()

    def __getattr__(self, attribute: str) -> Any:
        return getattr(self._network, attribute)


class _ScenarioGroup:
    def __init__(self, group: Any, scenario: Any) -> None:
        self._group = group
        self._scenario = scenario
        static = getattr(group, "static", None)
        if isinstance(static, pd.DataFrame):
            self.static = self._build_static(static)
        dynamic = getattr(group, "dynamic", None)
        if dynamic is not None:
            self.dynamic = {
                attribute: self._build_dynamic(frame) for attribute, frame in dynamic.items()
            }

    def __getattr__(self, attribute: str) -> Any:
        return getattr(self._group, attribute)

    def _build_static(self, static: pd.DataFrame) -> pd.DataFrame:
        index = static.index
        if not isinstance(index, pd.MultiIndex) or index.nlevels != _SCENARIO_LEVELS:
            return static
        held: pd.DataFrame = static[index.get_level_values(0) == self._scenario]
        return held.droplevel(0)

    def _build_dynamic(self, frame: pd.DataFrame) -> pd.DataFrame:
        columns = frame.columns
        if not isinstance(columns, pd.MultiIndex) or columns.nlevels != _SCENARIO_LEVELS:
            return frame
        held: pd.DataFrame = frame.loc[:, columns.get_level_values(0) == self._scenario]
        return held.droplevel(0, axis=1)


def _set_results_as_members(model: NetworkModel, held: NetworkModel, label: DimensionLabel) -> None:
    """Every result of ``held`` becomes a member of ``label`` on ``model``, which then
    holds no result under a plain name."""
    if held.status is NetworkStatus.SUCCEEDED and model.status is not NetworkStatus.SUCCEEDED:
        model.status = held.status
        model.metadata = dict(held.metadata)
    for component in held.components:
        declared = held.find_component_type(component.component_type)
        target = model.find_component(component.component_key)
        if declared is None or target is None:
            continue
        for parameter in component.parameters:
            if not declared.is_output_attribute(parameter.attribute):
                continue
            if target is component:
                target.remove_parameter(parameter.attribute)
            member = parameter.model_copy(
                update={"attribute": build_scenario_member_name(parameter.attribute, label.key)}
            )
            target.set_parameter(member, check_capability=False)


def _build_inputs_of_each_component(model: NetworkModel) -> dict[ComponentKey, dict[str, Any]]:
    return {
        component.component_key: _build_inputs(
            component, model.find_component_type(component.component_type)
        )
        for component in model.components
    }


def _set_members(
    model: NetworkModel,
    held: NetworkModel,
    label: DimensionLabel,
    plain_inputs: Mapping[ComponentKey, Mapping[str, Any]],
) -> list[LocatedMessage]:
    """Gives ``model`` a member of ``label`` for each input of ``held`` that differs from
    the one in ``plain_inputs``, the inputs of the first scenario, and answers each
    difference no member can hold."""
    problems: list[LocatedMessage] = []
    keys = dict.fromkeys(
        [component.component_key for component in model.components]
        + [component.component_key for component in held.components]
    )
    for key in keys:
        plain, own = model.find_component(key), held.find_component(key)
        if plain is None or own is None:
            _log_component_of_some_scenarios(key.component_type, key.name, label)
            continue
        declared = model.find_component_type(key.component_type)
        problems.extend(_set_component_members(plain, plain_inputs[key], own, declared, label))
    return problems


def _set_component_members(
    plain: ComponentModel,
    plain_values: Mapping[str, Any],
    own: ComponentModel,
    declared: ComponentType | None,
    label: DimensionLabel,
) -> list[LocatedMessage]:
    problems = [
        _build_problem(plain, attribute, label, _IS_NOT_DECLARED)
        for attribute in sorted({*plain.unmapped, *own.unmapped})
        if not _is_equal(plain.unmapped.get(attribute), own.unmapped.get(attribute))
    ]
    own_values = _build_inputs(own, declared)
    for attribute in sorted({*plain_values, *own_values}):
        default = _find_default(declared, attribute)
        plain_value = plain_values.get(attribute, default)
        own_value = own_values.get(attribute, default)
        if _is_equal(plain_value, own_value):
            continue
        member = _build_member(attribute, own_value, label)
        if member is None:
            problems.append(_build_problem(plain, attribute, label, _IS_NO_NUMBER))
            continue
        if member.value_kind is ValueKind.SERIES and bool(np.isnan(member.values).all()):
            _log_series_of_no_value(plain, attribute, label)
        plain.set_parameter(member, check_capability=False)
    return problems


def _build_inputs(component: ComponentModel, declared: ComponentType | None) -> dict[str, Any]:
    """What the component holds for each input: a series as its array, a curve as its
    parameter and any other value as the scalar it is."""
    held: dict[str, Any] = dict(component.metadata)
    for parameter in component.parameters:
        if parameter.value_kind is ValueKind.SERIES:
            held[parameter.attribute] = parameter.values
        elif parameter.value_kind is ValueKind.CONSTANT:
            held[parameter.attribute] = float(parameter.values[0])
        else:
            held[parameter.attribute] = parameter
    if declared is None:
        return held
    return {
        attribute: value
        for attribute, value in held.items()
        if not declared.is_output_attribute(attribute)
    }


def _find_default(declared: ComponentType | None, attribute: str) -> Any:
    """What a scenario holds where it sets no value. A number with no declared default is
    NaN, as PyPSA holds it, and the registry spells a default that is not finite as text.
    """
    found = None if declared is None else declared.find_parameter_type(attribute)
    if found is None:
        return None
    if found.default is None:
        return float("nan")
    if isinstance(found.default, str) and found.value_type in _NUMBERS:
        return NON_FINITE_BY_SPELLING.get(found.default, found.default)
    return found.default


def _is_equal(one: Any, other: Any) -> bool:
    if one is None or other is None:
        return one is None and other is None
    if isinstance(one, Parameter) or isinstance(other, Parameter):
        return bool(one == other)
    if is_series_value(one) or is_series_value(other):
        if not (is_series_value(one) and is_series_value(other)):
            return False
        return bool(np.array_equal(np.asarray(one), np.asarray(other), equal_nan=True))
    return is_scalar_equal(one, other)


def _build_member(attribute: str, value: Any, label: DimensionLabel) -> Parameter | None:
    name = build_scenario_member_name(attribute, label.key)
    if is_series_value(value):
        return Parameter(attribute=name, values=value)
    if isinstance(value, Real) and not isinstance(value, bool):
        return Parameter(attribute=name, value_kind=ValueKind.CONSTANT, values=(float(value),))
    return None


def _build_problem(
    component: ComponentModel, attribute: str, label: DimensionLabel, reason: str
) -> LocatedMessage:
    return LocatedMessage(
        type=_VALUE_BY_SCENARIO,
        component_type=component.component_type,
        name=component.name,
        attribute=attribute,
        message=(
            f"The value differs in the stochastic scenario {label.name!r}, and {reason}. "
            f"{_MAKE_THE_VALUE_EQUAL}"
        ),
    )


def _log_component_of_some_scenarios(component_type: str, name: str, label: DimensionLabel) -> None:
    logger.warning(
        "The stochastic scenario %r and the first stochastic scenario do not both hold this "
        "component, so the values that %r alone holds for it were not imported",
        label.name,
        label.name,
        extra=NetworkFileWarning.build_log_extra(component_type, name),
    )


def _log_series_of_no_value(
    component: ComponentModel, attribute: str, label: DimensionLabel
) -> None:
    logger.warning(
        "The series holds no value in the stochastic scenario %r. The import kept it as the "
        "file holds it, so a solve does not use the default of the attribute there, as PyPSA "
        "does not when it solves the file",
        label.name,
        extra=NetworkFileWarning.build_log_extra(
            component.component_type, component.name, attribute
        ),
    )


def _log_the_source_of_the_plain_values(dimension: NetworkDimension) -> None:
    names = [label.name for label in dimension.labels]
    logger.warning(
        "The file holds %d stochastic scenario%s. Each value the network holds under a plain "
        "name is the value of the first, %r. Every other stochastic scenario holds a value "
        "of its own only where it differs from that one",
        len(names),
        "" if len(names) == 1 else "s",
        names[0],
        extra=NetworkFileWarning.build_log_extra(SCENARIO),
    )


class _EachWarningOnce(logging.Filter):
    """A block under this logs each line of its thread once. Each scenario is read as a
    whole network, so a warning about a value the scenarios share would be logged once for
    each of them."""

    def __init__(self) -> None:
        super().__init__()
        self._thread = threading.get_ident()
        self._seen: set[tuple[Any, ...]] = set()
        self._loggers = _list_package_loggers()

    def __enter__(self) -> None:
        for held in self._loggers:
            held.addFilter(self)

    def __exit__(self, *raised: object) -> None:
        for held in self._loggers:
            held.removeFilter(self)

    @override
    def filter(self, record: logging.LogRecord) -> bool:
        if record.thread != self._thread:
            return True
        line = (record.levelno, record.getMessage(), getattr(record, _LOCATION, None))
        if line in self._seen:
            return False
        self._seen.add(line)
        return True


def _list_package_loggers() -> Sequence[logging.Logger]:
    return [
        held
        for name, held in list(logging.root.manager.loggerDict.items())
        if name.startswith(_PACKAGE_LOGGERS) and isinstance(held, logging.Logger)
    ]
