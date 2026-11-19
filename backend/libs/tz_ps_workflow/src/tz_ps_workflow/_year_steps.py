from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime

from tz_ps_models import CarriedAsset, ComponentModel, Framework

from tz_ps_conductor import DuplicateComponentError, Network
from tz_ps_workflow.errors import (
    BuildYearsNotSupportedError,
    TimestepNotADateError,
    YearNotOnTimeAxisError,
)


def validate_build_years_framework(framework: Framework) -> Framework:
    if not framework.supports_build_years:
        raise BuildYearsNotSupportedError(
            f"the framework {framework.name!r} does not support build years"
        )
    return framework


def parse_timestep_year(timestep: str) -> int:
    try:
        return datetime.fromisoformat(timestep).year
    except ValueError as error:
        raise TimestepNotADateError(f"the timestep {timestep!r} is not an ISO 8601 date") from error


def get_timesteps_in_year(net: Network, year: int) -> list[str]:
    timesteps = [timestep for timestep in net.timesteps if parse_timestep_year(timestep) == year]
    if not timesteps:
        raise YearNotOnTimeAxisError(f"the network {net.name!r} holds no timestep in {year}")
    return timesteps


def build_network_copy(net: Network) -> Network:
    return Network.parse_model(net.model.model_copy(deep=True))


def build_carried_copies(
    net: Network, carried_assets: Sequence[CarriedAsset], year: int
) -> list[ComponentModel]:
    return [_build_carried_copy(net, carried, year) for carried in carried_assets]


def validate_new_components(net: Network, components: Sequence[ComponentModel]) -> None:
    for component in components:
        if net.find_component(component.component_type, component.name) is not None:
            raise DuplicateComponentError(
                f"duplicate component {component.name!r} of type {component.component_type!r}"
            )


def _build_carried_copy(net: Network, carried: CarriedAsset, year: int) -> ComponentModel:
    source = carried.source
    held = net.get_component_handle(source.component_type, source.name).component
    copied: ComponentModel = held.model_copy(
        update={"name": f"{source.name}-{year}", **carried.values}, deep=True
    )
    return copied
