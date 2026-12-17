from __future__ import annotations

from collections import Counter
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass, field
from typing import NamedTuple

from tz_ps_models import (
    ComponentModel,
    DimensionLabel,
    NetworkDimension,
    NetworkModel,
    VersionId,
)
from tz_ps_models.dimensions import DimensionProblem, build_label_keys, find_declared_member_name
from tz_ps_models.errors import InvalidDimensionsError, UnknownDimensionError, UnknownLabelError

from tz_ps_conductor.errors import LabelRemovalProblem

Coordinate = tuple[str, str]
"""A dimension's name and the key of one of its labels."""


@dataclass(frozen=True)
class LabelEdit:
    name: str
    key: str | None = None
    """None for a new label, whose key the project makes from ``name``."""


@dataclass(frozen=True)
class DimensionEdit:
    name: str
    labels: tuple[LabelEdit, ...]
    data: Mapping[str, Sequence[float]] = field(default_factory=dict)


@dataclass(frozen=True)
class DimensionsEdit:
    """The dimensions a caller asks a network to hold in place of its own.

    ``removed_labels`` names each label the caller removes on purpose. A label the network
    holds and ``dimensions`` leaves out must be among them, so a caller that read an older
    version cannot remove a label it never saw. One that the network does not hold and the
    edit does not send is ignored. One the edit also sends is refused, held or not.
    """

    dimensions: tuple[DimensionEdit, ...]
    removed_labels: frozenset[Coordinate] = frozenset()

    @property
    def has_every_key(self) -> bool:
        return all(
            label.key is not None for dimension in self.dimensions for label in dimension.labels
        )


class RemovedLabel(NamedTuple):
    dimension: str
    key: str
    member_count: int


@dataclass(frozen=True)
class DimensionsCheck:
    version_id: VersionId
    problems: tuple[DimensionProblem, ...]
    removal_problems: tuple[LabelRemovalProblem, ...]
    removed_labels: tuple[RemovedLabel, ...]
    """Each label the edit removes that the network holds, in the network's order."""


def build_dimensions(
    held: Sequence[NetworkDimension], edit: DimensionsEdit
) -> tuple[NetworkDimension, ...]:
    """The dimensions ``edit`` asks for, each new label under a key that no label of its
    dimension holds, in ``held`` or in the edit."""
    held_keys = {dimension.name: {label.key for label in dimension.labels} for dimension in held}
    return tuple(
        _build_dimension(sent, held_keys.get(sent.name, set())) for sent in edit.dimensions
    )


def _build_dimension(sent: DimensionEdit, held_keys: Collection[str]) -> NetworkDimension:
    taken = {*held_keys, *(label.key for label in sent.labels if label.key is not None)}
    unkeyed = [label.name for label in sent.labels if label.key is None]
    built = iter(build_label_keys(unkeyed, taken) if unkeyed else ())
    labels = [
        DimensionLabel(key=next(built) if label.key is None else label.key, name=label.name)
        for label in sent.labels
    ]
    data = {name: tuple(values) for name, values in sent.data.items()}
    return NetworkDimension(name=sent.name, labels=tuple(labels), data=data)


def build_label_removal(
    held: Sequence[NetworkDimension],
    dimension: str,
    keys: Collection[str],
    data: Mapping[str, Sequence[float]] | None = None,
) -> DimensionsEdit:
    """The edit that removes the labels ``keys`` of ``dimension`` from ``held`` and keeps
    every other label and dimension as it is. ``data`` replaces the data of ``dimension``;
    with none, each label that stays keeps its own numbers. Removing every label leaves
    the dimension out.

    Raises UnknownDimensionError and UnknownLabelError, and InvalidDimensionsError for
    ``data`` sent when no label stays."""
    target = next((found for found in held if found.name == dimension), None)
    if target is None:
        raise UnknownDimensionError(dimension)
    unknown = next((key for key in keys if target.find_label(key) is None), None)
    if unknown is not None:
        raise UnknownLabelError(dimension, unknown)
    edits = []
    for found in held:
        kept = [
            index
            for index, label in enumerate(found.labels)
            if found is not target or label.key not in keys
        ]
        if not kept:
            if data is not None:
                raise InvalidDimensionsError(
                    [
                        DimensionProblem(
                            f"{dimension}.data",
                            "no label of the dimension stays, so it takes no data",
                        )
                    ]
                )
            continue
        own = {name: [values[index] for index in kept] for name, values in found.data.items()}
        edits.append(
            DimensionEdit(
                name=found.name,
                labels=tuple(
                    LabelEdit(name=found.labels[index].name, key=found.labels[index].key)
                    for index in kept
                ),
                data=data if found is target and data is not None else own,
            )
        )
    return DimensionsEdit(
        dimensions=tuple(edits), removed_labels=frozenset((dimension, key) for key in keys)
    )


def list_grown_label_counts(
    held: Sequence[NetworkDimension], edit: DimensionsEdit
) -> list[tuple[str, int]]:
    """Each dimension ``edit`` sends with more labels than ``held`` holds of it, and how
    many it sends. A caller checks these against the label limit before it makes a key."""
    held_counts = {dimension.name: len(dimension.labels) for dimension in held}
    return [
        (sent.name, len(sent.labels))
        for sent in edit.dimensions
        if len(sent.labels) > held_counts.get(sent.name, 0)
    ]


def list_removal_problems(
    held: Sequence[NetworkDimension], edit: DimensionsEdit
) -> list[LabelRemovalProblem]:
    """A label sent with no key is new, so the keys the edit sends are all it keeps."""
    removed = edit.removed_labels
    # A dict for its order: the problems of the labels also sent come in the order sent.
    kept = dict.fromkeys(
        (sent.name, label.key)
        for sent in edit.dimensions
        for label in sent.labels
        if label.key is not None
    )
    problems = [
        LabelRemovalProblem(
            dimension,
            key,
            f"the label {key!r} of the dimension {dimension!r} is left out, and is not "
            "named as removed",
        )
        for dimension, key in _list_coordinates(held)
        if (dimension, key) not in kept and (dimension, key) not in removed
    ]
    problems += [
        LabelRemovalProblem(
            dimension,
            key,
            f"the label {key!r} of the dimension {dimension!r} is named as removed, and is "
            "also sent",
        )
        for dimension, key in kept
        if (dimension, key) in removed
    ]
    return problems


def list_removed_labels(model: NetworkModel, edit: DimensionsEdit) -> list[RemovedLabel]:
    counts = Counter(
        coordinate
        for _, _, coordinates in list_members(model, edit.removed_labels)
        for coordinate in coordinates
    )
    return [
        RemovedLabel(dimension, key, counts[dimension, key])
        for dimension, key in _list_coordinates(model.dimensions)
        if (dimension, key) in edit.removed_labels
    ]


def list_members(
    model: NetworkModel, labels: Collection[Coordinate]
) -> list[tuple[ComponentModel, str, tuple[Coordinate, ...]]]:
    """Each member that names one of ``labels``: its component, its name and its
    coordinates."""
    declared = model.dimension_types
    found: list[tuple[ComponentModel, str, tuple[Coordinate, ...]]] = []
    for component in model.components:
        for parameter in component.parameters:
            if "[" not in parameter.attribute:
                continue
            member = find_declared_member_name(parameter.attribute, declared)
            if member is not None and any(held in labels for held in member.coordinates):
                found.append((component, parameter.attribute, member.coordinates))
    return found


def _list_coordinates(dimensions: Sequence[NetworkDimension]) -> list[Coordinate]:
    return [(dimension.name, label.key) for dimension in dimensions for label in dimension.labels]
