from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

import pandas as pd
from tz_ps_models.values import MetadataValue


@dataclass(frozen=True)
class ReadModel:
    """A Calliope model as a reader found it, already checked to be one Conductor can
    represent: the reader refuses anything else, so ``import_network`` trusts this.

    Each input's index level names are its dimensions and it holds no NaN; a value with
    no dimension is a one-element Series whose index is unnamed. ``timesteps`` is naive,
    in UTC. ``math`` holds the model's maths entries in the order Calliope applies them,
    each a file's content or None for a built-in file applied unchanged.
    """

    name: str
    timesteps: pd.DatetimeIndex
    inputs: Mapping[str, pd.Series]
    active_pairs: tuple[tuple[str, str], ...]
    """(node, tech), sorted."""
    settings: Mapping[str, MetadataValue]
    math: Mapping[str, Mapping[str, Any] | None]
    custom_parameters: frozenset[str]
    """Inputs only the model's custom maths declares, which go into ``unmapped``."""
    undeclared_inputs: frozenset[str] = frozenset()
    """Inputs neither Calliope nor the model's custom maths declares. They go into
    ``unmapped`` too, and the import warns for each place one lands. Each holds constants
    only: the reader leaves out one that varies over timesteps."""
    conductor: Any = None
    """The file's ``conductor`` attribute as the file holds it, unchecked, or None. The
    reader leaves out the ``conductor_constraints`` maths and every input it declares."""


def list_dimensions(values: pd.Series) -> list[str]:
    return [str(name) for name in values.index.names if name is not None]
