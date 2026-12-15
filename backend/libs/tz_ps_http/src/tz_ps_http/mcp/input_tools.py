from __future__ import annotations

import json
from collections.abc import Sequence
from typing import Annotated, TypedDict

from mcp.server import MCPServer
from mcp.types import CallToolResult
from pydantic import Field
from tz_ps_models import (
    ComponentSelection,
    ExtendedFloat,
    NetworkModel,
    NetworkRecord,
    UnknownAttributeError,
)

from tz_ps_conductor import Project
from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.version_comparison import WeightingSummary, build_weighting_summary
from tz_ps_http.mcp.result_tools import MAX_NAMED_ROWS, MAX_TIMESTEP_PAGE
from tz_ps_http.mcp.tool_support import (
    READ_ONLY,
    ResponseCap,
    as_version_id,
    calculate_next_offset,
    get_declared_type,
    raise_refusals_as_tool_errors,
)
from tz_ps_http.schemas import MAX_PAGE_LIMIT


class HeldConstraint(TypedDict):
    name: str
    expression: str
    description: str


class ConstraintPage(TypedDict):
    project: str
    name: str
    version_id: str
    total: int
    offset: int
    next_offset: int | None
    constraints: list[HeldConstraint]


class InputSeriesPage(TypedDict):
    project: str
    name: str
    version_id: str
    type: str
    attribute: str
    total: int
    offset: int
    next_offset: int | None
    timesteps: list[str]
    values: dict[str, list[ExtendedFloat | None]]
    missing_components: list[str]


class CountedValue(TypedDict):
    value: float
    count: int


class WeightingCounts(TypedDict):
    counts: list[CountedValue]
    other_count: int


class Weighting(WeightingCounts):
    values: list[float] | None


class TimestepsPage(TypedDict):
    project: str
    name: str
    version_id: str
    total: int
    first: str | None
    last: str | None
    offset: int
    next_offset: int | None
    timesteps: list[str]
    weightings: dict[str, Weighting]
    default_weightings: list[str]


def add_input_tools(server: MCPServer, cap: ResponseCap) -> None:
    @server.tool(annotations=READ_ONLY)
    def list_constraints(
        project: str,
        network: str,
        version_id: str | None = None,
        limit: Annotated[int, Field(ge=1, le=MAX_PAGE_LIMIT)] = 50,
        offset: Annotated[int, Field(ge=0)] = 0,
    ) -> Annotated[CallToolResult, ConstraintPage]:
        """Read one page of a network's custom constraints, each whole: its ``name``,
        ``expression`` and ``description``, in the order the network holds them.

        ``version_id`` omitted reads the current version. ``total`` counts every
        constraint; pass ``next_offset`` back as ``offset`` while it is not null.
        update_constraints changes them by name. read_constraint_cells reads the cells a
        solve gave a constraint, not its expression.
        """
        with raise_refusals_as_tool_errors():
            owner = Project.get(project)
            record = owner.get_network_record(network, version_id=as_version_id(version_id))
            held: list[HeldConstraint] = [
                {
                    "name": constraint.name,
                    "expression": constraint.expression,
                    "description": constraint.description,
                }
                for constraint in record.constraints
            ]
            return cap.build_page_within_cap(
                _build_source(owner, network, record), "constraints", held, offset, limit
            )

    @server.tool(annotations=READ_ONLY)
    def read_input_series(
        project: str,
        network: str,
        component_type: str,
        attribute: str,
        component_names: Annotated[list[str], Field(min_length=1, max_length=MAX_NAMED_ROWS)],
        limit: Annotated[int, Field(ge=1, le=MAX_TIMESTEP_PAGE)] = 100,
        offset: Annotated[int, Field(ge=0)] = 0,
        version_id: str | None = None,
    ) -> Annotated[CallToolResult, InputSeriesPage]:
        """Read the values of one input ``attribute`` of up to 20 named components of one
        ``component_type``, over one window of timesteps. For the statistics of a series
        use summarise_series, for a whole series export_series, and for an output of a
        solve read_output_series.

        ``values`` holds one list for each component, in the order of ``timesteps``.
        ``missing_components`` names each component that holds no series for the
        attribute: list_components answers its static value, if it sets one.
        ``version_id`` omitted reads the current version. The count of components times
        ``limit`` has a cap, 3,000 unless the server sets another, and a refusal names
        the ``limit`` it permits. Pass ``next_offset`` back as ``offset`` while it is not
        null. read_timesteps answers the snapshot weightings.
        """
        with raise_refusals_as_tool_errors():
            cap.validate_value_count(len(component_names), limit)
            owner = Project.get(project)
            record = owner.get_network_record(network, version_id=as_version_id(version_id))
            spellings = ComponentTypeSpellings.build_for_framework(record.framework_name)
            declared = get_declared_type(spellings, component_type)
            if declared.find_parameter_type(attribute) is None:
                raise UnknownAttributeError(f"{declared.name} declares no attribute {attribute!r}")
            read = owner.read_series(
                network,
                version_id=record.version.version_id,
                url_tokens=(declared.url_token,),
                attributes=(attribute,),
                component_names=component_names,
                offset=offset,
                limit=limit,
            )
            body = json.loads(b"".join(read.iterate_json()))
            values = body["series"].get(declared.url_token, {}).get(attribute, {})
            total = len(record.timesteps)

            def build_page(count: int) -> InputSeriesPage:
                labels = body["timesteps"][:count]
                return {
                    **_build_source(owner, network, record),
                    "type": declared.url_token,
                    "attribute": attribute,
                    "total": total,
                    "offset": offset,
                    "next_offset": calculate_next_offset(offset, len(labels), total),
                    "timesteps": labels,
                    "values": {
                        name: values[name][:count] for name in component_names if name in values
                    },
                    "missing_components": [name for name in component_names if name not in values],
                }

            return cap.build_result_within_cap(build_page, limit)

    @server.tool(annotations=READ_ONLY)
    def read_timesteps(
        project: str,
        network: str,
        version_id: str | None = None,
        limit: Annotated[int, Field(ge=0, le=MAX_TIMESTEP_PAGE)] = 0,
        offset: Annotated[int, Field(ge=0)] = 0,
    ) -> Annotated[CallToolResult, TimestepsPage]:
        """Read a network's time axis and snapshot weightings, solved or not: the count of
        timesteps as ``total``, the ``first`` and ``last`` label, and one window of labels.
        get_network answers the count of timesteps alone.

        ``limit`` is how many labels to read from ``offset``, at most 500; 0, the
        default, reads none, and ``next_offset`` is then null. A label is the text
        slice_timesteps takes in ``keep``. Each weighting answers ``counts``: its
        distinct values, most common first, at most five, each with the count of
        timesteps that hold it, and ``other_count`` for the timesteps of every other
        value. A weighting that is equal at every timestep is one value and its count,
        and its ``values`` is null; another holds one value for each label of
        ``timesteps``. ``default_weightings`` names the weightings the network does not
        set, which are 1. ``version_id`` omitted reads the current version.
        """
        with raise_refusals_as_tool_errors():
            owner = Project.get(project)
            record = owner.get_network_record(network, version_id=as_version_id(version_id))
            model = _read_model_without_components(owner, network, record)
            weightings = model.build_snapshot_weightings()
            labels = record.timesteps
            total = len(labels)

            def build_page(count: int) -> TimestepsPage:
                window = list(labels[offset : offset + count])
                return {
                    **_build_source(owner, network, record),
                    "total": total,
                    "first": labels[0] if labels else None,
                    "last": labels[-1] if labels else None,
                    "offset": offset,
                    "next_offset": None
                    if limit == 0
                    else calculate_next_offset(offset, len(window), total),
                    "timesteps": window,
                    "weightings": {
                        name: _build_weighting(held, offset, len(window))
                        for name, held in weightings.items()
                    },
                    "default_weightings": [
                        name for name in weightings if name not in model.snapshot_weightings
                    ],
                }

            return cap.build_result_within_cap(build_page, limit)


class _Source(TypedDict):
    project: str
    name: str
    version_id: str


def _build_source(owner: Project, network: str, record: NetworkRecord) -> _Source:
    return {"project": owner.name, "name": network, "version_id": str(record.version.version_id)}


def _read_model_without_components(
    owner: Project, network: str, record: NetworkRecord
) -> NetworkModel:
    """A selection that names no component reads none, whatever its type and whatever the
    network holds."""
    return owner.get_network_no_series(
        network,
        version_id=record.version.version_id,
        components=ComponentSelection("none", names=frozenset()),
    ).results_model


def build_weighting_counts(summary: WeightingSummary) -> WeightingCounts:
    return {
        "counts": [
            {"value": counted.value, "count": counted.snapshots} for counted in summary.values
        ],
        "other_count": summary.other_snapshots,
    }


def _build_weighting(held: Sequence[float], offset: int, count: int) -> Weighting:
    summary = build_weighting_summary(held)
    return {
        **build_weighting_counts(summary),
        "values": None if len(summary.values) <= 1 else list(held[offset : offset + count]),
    }
