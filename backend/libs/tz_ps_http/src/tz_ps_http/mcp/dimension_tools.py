from __future__ import annotations

from typing import Annotated, NotRequired, TypedDict

from mcp.server import MCPServer
from mcp.server.mcpserver import Context
from pydantic import Field, with_config
from tz_ps_models.errors import UnknownDimensionError, UnknownLabelError

from tz_ps_conductor import Project
from tz_ps_conductor.dimension_edits import DimensionEdit, DimensionsEdit, LabelEdit
from tz_ps_conductor.errors import InvalidLabelRemovalError
from tz_ps_http.mcp.errors import McpError
from tz_ps_http.mcp.tool_support import (
    REMOVES,
    REPLACES,
    SavedVersion,
    build_saved_version,
    build_version_description,
    raise_refusals_as_tool_errors,
    validate_current_version,
)
from tz_ps_http.schemas import VersionTitle


@with_config(extra="forbid")
class LabelToSet(TypedDict):
    name: str
    key: NotRequired[str]


@with_config(extra="forbid")
class DimensionToSet(TypedDict):
    name: str
    labels: list[LabelToSet]
    data: NotRequired[dict[str, list[float]]]


class RemovedLabel(TypedDict):
    key: str
    member_count: int


class RemovedLabels(SavedVersion):
    removed: list[RemovedLabel]


def add_dimension_tools(server: MCPServer) -> None:
    @server.tool(annotations=REPLACES)
    def set_dimensions(
        ctx: Context,
        project: str,
        network: str,
        expected_version_id: str,
        dimensions: list[DimensionToSet],
        title: VersionTitle | None = None,
        description: str = "",
    ) -> SavedVersion:
        """Replace a network's dimensions with those sent, as one new version with no
        results.

        Send every dimension the network is to hold, as get_network answers them: its
        ``name``, its ``labels`` in order, and ``data``, for each weighting one number
        for each label, such as the probability of each stochastic scenario. A label the
        network holds is sent with its ``key``, and a new ``name`` renames it. A label
        sent with no ``key`` is new, and takes a key made from its name.

        A label the network holds and ``dimensions`` leaves out is refused:
        remove_labels removes it. A refusal writes nothing.
        ``title`` and ``description`` name the version in the history.
        """
        with raise_refusals_as_tool_errors():
            owner = Project.get(project)
            before = validate_current_version(owner, network, expected_version_id)
            edit = DimensionsEdit(
                dimensions=tuple(
                    DimensionEdit(
                        name=sent["name"],
                        labels=tuple(
                            LabelEdit(name=label["name"], key=label.get("key"))
                            for label in sent["labels"]
                        ),
                        data=sent.get("data", {}),
                    )
                    for sent in dimensions
                )
            )
            try:
                saved = owner.update_dimensions_from_edit(
                    network,
                    edit,
                    title=title or "set dimensions",
                    description=build_version_description(ctx, description),
                    expected_version_id=before,
                )
            except InvalidLabelRemovalError as refused:
                raise McpError(
                    f"{refused}; set_dimensions removes no label, and remove_labels removes "
                    "a label with each member that names it"
                ) from refused
        return build_saved_version(owner, network, saved, before)

    @server.tool(annotations=REMOVES)
    def remove_labels(
        ctx: Context,
        project: str,
        network: str,
        expected_version_id: str,
        dimension: str,
        keys: Annotated[list[str], Field(min_length=1)],
        data: dict[str, list[float]] | None = None,
        title: VersionTitle | None = None,
        description: str = "",
    ) -> RemovedLabels:
        """Remove labels from one ``dimension`` of a network, such as stochastic scenarios,
        and every member that names one of them, as one new version with no results.

        ``keys`` names the labels to remove. Each member of a removed label, a value or
        a series the label holds of its own, is discarded, and ``removed`` counts them
        for each label.

        ``data`` holds, for each weighting, one number for each label that stays, in the
        labels' order. Omitted, each label that stays keeps its own numbers, which the
        framework can refuse: the probabilities of stochastic scenarios must still add
        up to 1. Removing every label removes the dimension. A refusal writes nothing.
        ``title`` and ``description`` name the version in the history.
        """
        with raise_refusals_as_tool_errors():
            owner = Project.get(project)
            before = validate_current_version(owner, network, expected_version_id)
            held = owner.get_network_record(network, version_id=before).dimensions
            target = next((found for found in held if found.name == dimension), None)
            if target is None:
                raise UnknownDimensionError(dimension)
            held_keys = [label.key for label in target.labels]
            unknown = next((key for key in keys if key not in held_keys), None)
            if unknown is not None:
                raise UnknownLabelError(dimension, unknown)
            kept = [index for index, key in enumerate(held_keys) if key not in keys]
            edits = []
            for found in held:
                positions = kept if found is target else range(len(found.labels))
                if not positions:
                    continue
                own = {
                    name: [values[index] for index in positions]
                    for name, values in found.data.items()
                }
                edits.append(
                    DimensionEdit(
                        name=found.name,
                        labels=tuple(
                            LabelEdit(name=found.labels[index].name, key=found.labels[index].key)
                            for index in positions
                        ),
                        data=data if found is target and data is not None else own,
                    )
                )
            edit = DimensionsEdit(
                dimensions=tuple(edits),
                removed_labels=frozenset((dimension, key) for key in keys),
            )
            removed = owner.build_dimensions_check(network, edit).removed_labels
            saved = owner.update_dimensions_from_edit(
                network,
                edit,
                title=title or f"remove {len(set(keys))} label(s) of {dimension}",
                description=build_version_description(ctx, description),
                expected_version_id=before,
            )
        return {
            **build_saved_version(owner, network, saved, before),
            "removed": [{"key": gone.key, "member_count": gone.member_count} for gone in removed],
        }
