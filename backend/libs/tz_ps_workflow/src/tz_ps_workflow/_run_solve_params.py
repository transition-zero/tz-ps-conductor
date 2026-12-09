from __future__ import annotations

import copy
from collections.abc import Mapping

from pydantic import JsonValue
from tz_ps_models import Framework, InvalidSolveParamsError, SolveParamFailure

from tz_ps_conductor import get_runner

SolveParamsByFramework = Mapping[str, Mapping[str, JsonValue]]
"""The solve params of a run, under the name of the framework whose options they choose."""

_WRITES_INPUTS = (
    "changes inputs once a solve succeeds, so a solve step's own params may choose it and "
    "a run's may not"
)


def build_run_solve_params(given: SolveParamsByFramework) -> dict[str, dict[str, JsonValue]]:
    """Keyed by the name the framework registers, which a stored network may spell in
    another case."""
    run_params: dict[str, dict[str, JsonValue]] = {}
    for framework, params in given.items():
        registered = _get_unclaimed_name(framework, run_params)
        run_params[registered] = copy.deepcopy(dict(params))
        _validate_framework_params(framework, run_params[registered])
    return run_params


def build_step_solve_params(
    run_params: SolveParamsByFramework, framework: str, chosen: Mapping[str, JsonValue]
) -> dict[str, JsonValue]:
    options = get_runner().build_solve_options(framework)
    defaults = run_params.get(Framework.get(framework).name, {})
    return options.build_merged_params(defaults, chosen)


def _get_unclaimed_name(framework: str, run_params: SolveParamsByFramework) -> str:
    registered = Framework.get(framework).name
    if registered in run_params:
        message = f"names the framework {registered!r}, as another key does"
        raise InvalidSolveParamsError([SolveParamFailure(framework, message)])
    return registered


def _validate_framework_params(framework: str, params: Mapping[str, JsonValue]) -> None:
    options = get_runner().build_solve_options(framework)
    failures = [
        SolveParamFailure(name, _WRITES_INPUTS)
        for name, value in params.items()
        if value is not None
        and (option := options.find_option(name)) is not None
        and option.writes_inputs
    ]
    try:
        options.validate_params(params)
    except InvalidSolveParamsError as refused:
        scoped = {failure.param for failure in failures}
        failures.extend(
            failure for failure in refused.failures if failure.param.split(".", 1)[0] not in scoped
        )
    if failures:
        raise InvalidSolveParamsError(
            SolveParamFailure(f"{framework}.{failure.param}", failure.message)
            for failure in sorted(failures, key=lambda failure: failure.param)
        )
