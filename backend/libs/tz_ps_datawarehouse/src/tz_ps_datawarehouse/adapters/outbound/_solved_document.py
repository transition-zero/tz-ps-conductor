"""How a version a run authored is built, from the parent version and what the solve
wrote.

Every rule here works on the stored document. The warehouse authors such a version
without ever building a ``NetworkModel``, which would put every stored number into
Python.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from tz_ps_models import (
    FloatArray,
    Framework,
    NetworkStatus,
    SeriesIdentity,
    document_without_results,
    list_component_keys,
    list_input_parameters,
    list_output_parameters,
)
from tz_ps_models.parameter import ValueKind, ValueType
from tz_ps_ports import StoredObject

from tz_ps_datawarehouse.adapters.outbound._series_codec import (
    IncompleteSeries,
    SeriesReader,
    _build_document_without_dropped,
    build_parameter_identity,
)

_FRAMEWORK_NAME = "framework_name"

_PARAMETERS = "parameters"

_COMPONENTS = "components"

_VALUE_KIND = "value_kind"

_VALUES = "values"

_METADATA = "metadata"

_STATUS = "status"

_TIMESTEPS = "timesteps"


def build_solved_document(parent: Mapping[str, Any], solved: Mapping[str, Any]) -> dict[str, Any]:
    """The parent version's document carrying what one solve produced.

    ``solved`` is the handover's topology document. The status comes from it rather than
    from an outcome, because the warehouse never sees one: #208 §6 puts the network
    metadata, the status, the timesteps and the statics in that document.

    Only the solved document's *output* parameters are taken. A solver reads its results
    off frames carrying the inputs too, and an input written here would become the
    network's own, which no later edit would take back out.
    """
    document = document_without_results(parent)
    kept = _list_outputs_the_parent_can_hold(document, solved)
    document[_PARAMETERS] = [*document[_PARAMETERS], *kept]
    document[_METADATA] = dict(solved.get(_METADATA) or {})
    # Parsed before the write, not after it: _write_document replaces the stored version
    # and sweeps the parent's series, and a status nothing reads back would commit first.
    document[_STATUS] = NetworkStatus(solved[_STATUS]).value
    document[_TIMESTEPS] = _build_timesteps(parent, solved)
    return document


def build_solved_document_with_changed_inputs(
    parent: Mapping[str, Any], solved: Mapping[str, Any]
) -> dict[str, Any]:
    """As ``build_solved_document``, onto the parent carrying each input the solve changed.
    Inputs and outputs alike are told apart by the parent's framework, which a solved
    document need not name. A series in the solve's parquet takes the parent's place whether
    it is an input or an output, so the plain ``ParquetSeriesReader`` reads it."""
    framed = {**solved, _FRAMEWORK_NAME: parent[_FRAMEWORK_NAME]}
    return build_solved_document(build_document_with_changed_inputs(parent, framed), framed)


def build_document_with_changed_inputs(
    parent: Mapping[str, Any], solved: Mapping[str, Any]
) -> dict[str, Any]:
    """The parent version's document without its results, each input the solved document
    names for a component the parent holds written in place of the parent's value.

    Only the solved document's *input* parameters are taken, and none of its metadata or
    status: a run that changes inputs writes no results. What is an input is asked of the
    parent's framework, which a solved document need not name. A series in the solve's
    parquet replaces the parent's afterwards, through a ``ChangedInputsReader``.
    """
    document = document_without_results(parent)
    held = list_component_keys(document)
    framed = {**solved, _FRAMEWORK_NAME: parent[_FRAMEWORK_NAME]}
    changed = [
        parameter
        for parameter in list_input_parameters(framed)
        if (str(parameter.get("component_type", "")), str(parameter.get("component_name", "")))
        in held
    ]
    replaced = {build_parameter_identity(dict(parameter)) for parameter in changed}
    document = _build_document_without_dropped(document, replaced)
    constants = [parameter for parameter in changed if _is_constant(parameter)]
    document[_COMPONENTS] = _build_components_with_constants(
        document.get(_COMPONENTS) or [], constants, _find_framework(parent)
    )
    document[_PARAMETERS] = [
        *document[_PARAMETERS],
        *(parameter for parameter in changed if not _is_constant(parameter)),
    ]
    document[_TIMESTEPS] = _build_timesteps(parent, solved)
    return document


def _is_constant(parameter: Mapping[str, Any]) -> bool:
    return parameter.get(_VALUE_KIND) == ValueKind.CONSTANT.value


def _find_framework(parent: Mapping[str, Any]) -> Framework | None:
    name = str(parent.get(_FRAMEWORK_NAME, ""))
    return Framework.get(name) if Framework.is_registered(name) else None


def _build_components_with_constants(
    components: Sequence[Mapping[str, Any]],
    constants: Sequence[Mapping[str, Any]],
    framework: Framework | None,
) -> list[dict[str, Any]]:
    """A constant input goes in its component's body, because a component read shows no
    constant held as a parameter entry."""
    fields: dict[tuple[str, str], dict[str, Any]] = {}
    for parameter in constants:
        component_type = str(parameter.get("component_type", ""))
        attribute = str(parameter.get("attribute", ""))
        fields.setdefault((component_type, str(parameter.get("component_name", ""))), {})[
            attribute
        ] = _as_field_value(framework, component_type, attribute, parameter[_VALUES][0])
    return [
        {**component, **fields.get((component["component_type"], component["name"]), {})}
        for component in components
    ]


def _as_field_value(
    framework: Framework | None, component_type: str, attribute: str, value: Any
) -> Any:
    """A handover spells every constant as a number, and a flag's field holds a bool."""
    declared = None if framework is None else framework.find_component_type(component_type)
    found = None if declared is None else declared.find_parameter_type(attribute)
    if found is not None and found.value_type is ValueType.BOOL:
        return bool(value)
    return value


@dataclass(frozen=True)
class ChangedInputsReader:
    """The input series of a solve's parquet. An output series there stays in the parquet,
    and no write copies it, because a run that changes inputs writes no results."""

    reader: SeriesReader
    framework_name: str

    @property
    def parquet(self) -> StoredObject:
        return self.reader.parquet

    @property
    def max_inline_length(self) -> int | None:
        return self.reader.max_inline_length

    def read_incomplete_series(self) -> dict[SeriesIdentity, IncompleteSeries]:
        return self.reader.read_incomplete_series()

    def read_lengths(self) -> dict[SeriesIdentity, int]:
        lengths = self.reader.read_lengths()
        inputs = list_input_parameters(
            {
                "framework_name": self.framework_name,
                "parameters": [
                    {
                        "component_type": component_type,
                        "component_name": name,
                        "attribute": attribute,
                    }
                    for component_type, name, attribute in lengths
                ],
            }
        )
        kept = {build_parameter_identity(dict(parameter)) for parameter in inputs}
        return {identity: length for identity, length in lengths.items() if identity in kept}

    def read_values(self, identities: Sequence[SeriesIdentity]) -> dict[SeriesIdentity, FloatArray]:
        return self.reader.read_values(identities)


def _list_outputs_the_parent_can_hold(
    document: Mapping[str, Any], solved: Mapping[str, Any]
) -> list[Mapping[str, Any]]:
    """An edit can remove or rename a component while the solve runs. A parameter naming
    a component the parent no longer holds saves and then fails every later read."""
    held = list_component_keys(document)
    return [
        parameter
        for parameter in list_output_parameters(solved)
        if (str(parameter.get("component_type", "")), str(parameter.get("component_name", "")))
        in held
    ]


def _build_timesteps(parent: Mapping[str, Any], solved: Mapping[str, Any]) -> list[Any]:
    """The solver chose the axis when the network declared none, and the version has to
    carry it or the series it now holds index nothing."""
    declared = list(parent.get(_TIMESTEPS) or [])
    return declared or list(solved.get(_TIMESTEPS) or [])
