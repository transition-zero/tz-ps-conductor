"""The bodies that describe a framework, shared by the REST routes and the MCP resources,
so the two answer the same JSON."""

from __future__ import annotations

from collections.abc import Sequence

from tz_ps_models import (
    ComponentType,
    CurveSupport,
    FieldReference,
    Framework,
    ParameterType,
    RunMethod,
    SolveOption,
    list_incoming_references,
)

from tz_ps_http import schemas


def build_component_type_summary_page(
    framework: Framework, descriptions: bool
) -> schemas.ComponentTypeSummaryPage:
    declared = sorted(
        framework.component_types, key=lambda component_type: component_type.url_token
    )
    return schemas.ComponentTypeSummaryPage(
        items=[
            build_component_type_summary(component_type, descriptions)
            for component_type in declared
        ]
    )


def build_standard_type_page(
    framework: Framework, component_type: ComponentType
) -> schemas.StandardTypePage:
    return schemas.StandardTypePage(
        items=[
            schemas.StandardType(name=standard_type.name, values=standard_type.values)
            for standard_type in framework.list_standard_types(component_type.name)
        ]
    )


def build_run_method_page(
    methods: Sequence[RunMethod], descriptions: bool
) -> schemas.RunMethodPage:
    return schemas.RunMethodPage(
        items=[build_run_method(method, descriptions) for method in methods]
    )


def build_run_method(method: RunMethod, descriptions: bool) -> schemas.RunMethod:
    return schemas.RunMethod(
        name=method.name,
        label=method.label,
        description=method.description if descriptions else None,
        preconditions=[held.name for held in method.preconditions],
        writes=method.writes,
        has_objective=method.has_objective,
        is_offered=method.is_offered,
        options=[build_solve_option(option, descriptions) for option in method.options.options],
    )


def build_solve_option(option: SolveOption, descriptions: bool) -> schemas.SolveOption:
    held = option.model_dump()
    return schemas.SolveOption.model_validate(
        {**held, "description": held["description"] if descriptions else None}
    )


def build_component_type_summary(
    component_type: ComponentType, descriptions: bool
) -> schemas.ComponentTypeSummary:
    return schemas.ComponentTypeSummary(
        component_type=component_type.name,
        url_token=component_type.url_token,
        description=component_type.description if descriptions else None,
        field_count=len(component_type.parameter_types),
        display=_build_component_type_display(component_type),
    )


def _build_component_type_display(component_type: ComponentType) -> schemas.ComponentTypeDisplay:
    display = component_type.display
    return schemas.ComponentTypeDisplay(
        glyph=display.glyph,
        rank=display.rank,
        visibility=display.visibility,
        section=schemas.ComponentTypeSection(slug=display.section.slug, rank=display.section.rank),
        parent=display.parent,
    )


def build_component_type_description(
    component_type: ComponentType, declared: tuple[ComponentType, ...], descriptions: bool
) -> schemas.ComponentTypeDescription:
    return schemas.ComponentTypeDescription(
        component_type=component_type.name,
        url_token=component_type.url_token,
        description=component_type.description if descriptions else None,
        display=_build_component_type_display(component_type),
        fields=[
            _build_field_description(field, descriptions)
            for field in component_type.parameter_types
        ],
        port_families=[
            schemas.PortFamily(
                name=family.name,
                base=family.base,
                input=family.input,
                pattern=family.pattern,
                members=family.members,
                references=_build_field_reference(family.references),
            )
            for family in component_type.port_families
        ],
        referenced_by=_list_incoming_references(component_type, declared),
    )


def _list_incoming_references(
    target: ComponentType, declared: tuple[ComponentType, ...]
) -> list[schemas.IncomingReference]:
    return [
        schemas.IncomingReference(
            component_type=incoming.component_type,
            field=incoming.field,
            pattern=incoming.pattern,
        )
        for incoming in list_incoming_references(target, declared)
    ]


def _build_field_description(
    parameter_type: ParameterType, descriptions: bool
) -> schemas.FieldDescription:
    return schemas.FieldDescription(
        name=parameter_type.name,
        display_name=parameter_type.display_name,
        description=parameter_type.description if descriptions else None,
        value_type=parameter_type.value_type,
        unit=parameter_type.unit,
        default=parameter_type.default,
        required=parameter_type.required,
        series_support=parameter_type.series_support,
        is_output=parameter_type.is_output_field,
        kind=parameter_type.kind,
        curve=_build_curve_support(parameter_type.curve),
        references=_build_field_reference(parameter_type.references),
        default_rank=parameter_type.default_rank,
        group=parameter_type.group,
        paired_input=parameter_type.paired_input,
        allowed_values=None
        if parameter_type.allowed_values is None
        else list(parameter_type.allowed_values),
    )


def _build_field_reference(reference: FieldReference | None) -> schemas.FieldReference | None:
    if reference is None:
        return None
    return schemas.FieldReference(
        kind=reference.kind,
        component_types=list(reference.component_types),
        type_from_field=reference.type_from_field,
        component_type=reference.component_type,
        strength=reference.strength,
        also_catalogue=reference.also_catalogue,
    )


def _build_curve_support(curve: CurveSupport | None) -> schemas.CurveSupport | None:
    if curve is None:
        return None
    return schemas.CurveSupport(x=curve.x, scaled_by=curve.scaled_by, one_sign=curve.one_sign)


def build_constraint_vocabulary(framework: Framework) -> schemas.ConstraintVocabulary:
    return schemas.ConstraintVocabulary.model_validate(
        {
            **framework.constraint_vocabulary.model_dump(mode="json"),
            "measure_keys": [*framework.measure_keys],
        }
    )
