from __future__ import annotations

from typing import TYPE_CHECKING

from tz_ps_expressions import list_framework_built_ins, list_framework_measures
from tz_ps_models import UnknownComponentTypeError, UnknownFrameworkError
from tz_ps_models.references import list_incoming_references

from tests.acceptance.drivers.framework_descriptions import Description, FrameworkChecks
from tz_ps_conductor import Framework, get_runner
from tz_ps_conductor.dependencies import discover_frameworks

if TYPE_CHECKING:
    from tz_ps_models import ComponentType, ParameterType

    from tests.acceptance.drivers.interfaces import MeasureGroup


class PythonFrameworkDriver(FrameworkChecks):
    def __init__(self) -> None:
        # A notebook discovers the frameworks on its first registry read, which the test
        # process turns off, so a scenario run alone would find no framework.
        discover_frameworks()

    def _list_installed(self) -> list[Description]:
        return [
            {"name": held.name, "version": held.version} for held in Framework.list_frameworks()
        ]

    def _find_framework(self, framework: str) -> Description | None:
        try:
            found = Framework.get(framework)
        except UnknownFrameworkError:
            return None
        return {"name": found.name, "version": found.version}

    def _list_component_types(self, framework: str) -> list[Description]:
        return [
            {"component_type": held.name, "url_token": held.url_token}
            for held in Framework.get(framework).component_types
        ]

    def _find_component_type(self, framework: str, component_type: str) -> Description | None:
        found = Framework.get(framework)
        try:
            declared = found.get_component_type(component_type)
        except UnknownComponentTypeError:
            return None
        return _build_description(declared, found.component_types)

    def _list_standard_types(self, framework: str, component_type: str) -> list[Description]:
        return [
            held.model_dump(mode="json")
            for held in Framework.get(framework).list_standard_types(component_type)
        ]

    def _list_measures(self, framework: str, group: MeasureGroup) -> list[Description]:
        name = Framework.get(framework).name
        listed = list_framework_measures if group == "measures" else list_framework_built_ins
        return [
            {
                "name": held.name,
                "arguments": list(held.arguments),
                "description": held.description,
                "unit": held.get_unit(name),
                "dimensions": list(held.dimensions),
                "component_types": None
                if held.component_types is None
                else sorted(held.component_types),
            }
            for held in listed(name)
        ]

    def _list_methods(self, framework: str) -> list[Description]:
        return [
            {
                **held.model_dump(mode="json", exclude={"options"}),
                "options": [option.name for option in held.options.options],
            }
            for held in get_runner().list_methods(Framework.get(framework).name)
        ]

    def _is_taking_constraints(self, framework: str) -> bool:
        return Framework.get(framework).supports_constraints

    def _find_constraint_vocabulary(self, framework: str) -> Description | None:
        try:
            found = Framework.get(framework)
        except UnknownFrameworkError:
            return None
        return {
            **found.constraint_vocabulary.model_dump(mode="json"),
            "measure_keys": list(found.measure_keys),
        }


def _build_description(declared: ComponentType, every: tuple[ComponentType, ...]) -> Description:
    return {
        "component_type": declared.name,
        "url_token": declared.url_token,
        "description": declared.description,
        "fields": [_build_field_description(held) for held in declared.parameter_types],
        "port_families": [held.model_dump(mode="json") for held in declared.port_families],
        "referenced_by": [
            {"component_type": held.component_type, "field": held.field, "pattern": held.pattern}
            for held in list_incoming_references(declared, every)
        ],
    }


def _build_field_description(held: ParameterType) -> Description:
    return {
        "name": held.name,
        "description": held.description,
        "unit": held.unit,
        "default": held.default,
        "required": held.required,
        "is_output": held.is_output_field,
        "kind": held.kind.value,
        "curve": None if held.curve is None else held.curve.model_dump(mode="json"),
        "references": None if held.references is None else held.references.model_dump(mode="json"),
        "default_rank": held.default_rank,
    }
