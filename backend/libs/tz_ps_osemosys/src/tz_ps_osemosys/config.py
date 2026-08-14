"""The otoole configuration - what a data file's columns mean.

OSeMOSYS ships no schema with a data file. otoole's ``config.yaml`` supplies the
missing half: every set, and every parameter with its ordered index sets and its
default. That index tuple is what lets a parameter be placed generically - which
set names the component, which is the year axis, which are the coordinates.

The configuration comes from the caller, so it can disagree with the registry -
the one ``otoole setup config`` writes declares ``TradeRoute`` with a single
region, dropping the other end of every trade link. A declaration naming sets the
parameter does not have is refused here; one that merely drops a position is
recorded and left to the importer, which refuses it once the data proves the loss.
"""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import yaml

from tz_ps_osemosys.errors import (
    ConfigDisagreesWithRegistryError,
    MalformedConfigError,
    MissingDefaultError,
    RepeatedIndexSetError,
)
from tz_ps_osemosys.mapping import REGISTRY_NAMES
from tz_ps_osemosys.registry import VALUE_COLUMN, columns_for_param, default_for_param
from tz_ps_osemosys.validity import (
    reject_a_configuration_missing_a_structural_set,
    reject_a_parameter_indexed_by_an_undeclared_set,
    reject_a_set_this_package_does_not_model,
)

SET = "set"
PARAM = "param"
# otoole configurations also declare solver outputs. They are not inputs to a
# model, so they are skipped - by name, so a typo cannot fall through as one.
RESULT = "result"


@dataclass(frozen=True)
class ParameterSpec:
    name: str
    indices: tuple[str, ...]
    default: float


@dataclass(frozen=True)
class OsemosysConfig:
    sets: tuple[str, ...]
    parameters: dict[str, ParameterSpec]
    lossy_parameters: frozenset[str] = frozenset()
    """Parameters declared with fewer index positions than they have.

    otoole's own default configuration declares ``TradeRoute`` with one region,
    which loses a link's other end - but only if the model states any trade. So
    they are recorded here and the importer refuses them when their file has
    rows, rather than the configuration being refused outright."""


def _reject_repeated_index_sets(name: str, indices: tuple[str, ...]) -> None:
    """Refuse an index tuple naming the same set twice.

    Coordinates are keyed by name, so a repeated set keeps only the last column
    and silently loses the rest. OSeMOSYS's own case is ``TradeRoute[r,rr,f,y]``,
    a from/to region pair - but a correct configuration names the second position
    distinctly (otoole calls it ``_REGION``), so this fires only for one that
    genuinely repeats.
    """
    repeated = sorted({index for index, count in Counter(indices).items() if count > 1})
    if repeated:
        raise RepeatedIndexSetError(
            f"{name}{list(indices)} names {', '.join(repeated)} more than once. "
            f"Each index position needs a distinct name, or only the last column "
            f"of the repeat would be kept."
        )


def _drops_an_index_position(name: str, indices: tuple[str, ...]) -> bool:
    """Whether an index tuple omits a position the registry says the parameter has.

    An index tuple that *contradicts* the registry - naming a set the parameter
    does not have - is refused here, because no data could make it right. One that
    merely drops a position loses data only if the model states any, so it is
    reported back for the importer to refuse when that parameter's file has rows.
    A configuration written for a single-region model declares ``TradeRoute`` as
    region, fuel and year, and the link's other end is gone before anything of
    ours sees the data.

    Which sets are compared, not their order. otoole's own configuration orders
    ``CapacityFactor`` as region, technology, timeslice, year while the registry
    records region, technology, year, timeslice - both correct, describing
    different things. The configuration is authoritative for the order columns
    appear in; the registry for which sets index the parameter at all.
    """
    authoritative = columns_for_param(name)
    if authoritative is None:
        return False  # a parameter the registry does not model is the caller's to define
    expected = {column for column in authoritative if column != VALUE_COLUMN}
    declared = {REGISTRY_NAMES.get(index, index) for index in indices}
    if declared == expected:
        return False
    if declared < expected:
        # A dropped index position loses data only if the model states any. The
        # configuration otoole hands every new user drops one, so refusing here
        # would refuse the common case for a fault it may not have.
        return True
    raise ConfigDisagreesWithRegistryError(
        f"{name} is declared with {sorted(declared)} but is indexed by {sorted(expected)}. "
        f"Reading it as declared would put values under coordinates the parameter "
        f"does not have, or drop the ones it does."
    )


class _RejectDuplicateKeys(yaml.SafeLoader):
    """A loader that refuses a mapping naming the same key twice.

    YAML keeps the last of duplicate keys, so the earlier declaration - and any
    difference between them - would disappear without a word. The parser decides
    what a key is, rather than the text being scanned for one: a quoted name is
    the same declaration as an unquoted one and has to be refused the same way.
    """


def _construct_mapping(loader: yaml.SafeLoader, node: yaml.MappingNode, deep: bool = False) -> Any:
    seen: set[Any] = set()
    for key_node, _ in node.value:
        key = loader.construct_object(key_node, deep=deep)
        if key in seen:
            raise MalformedConfigError(
                f"declares {key} more than once; only the last of each would be read."
            )
        seen.add(key)
    return yaml.SafeLoader.construct_mapping(loader, node, deep=deep)


_RejectDuplicateKeys.add_constructor(
    yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG, _construct_mapping
)


def load_config(path: str | Path) -> OsemosysConfig:
    """Read an otoole configuration, refusing one that cannot be represented.

    Checked when the configuration is read rather than where it is used, so
    every entry point - importing a folder, importing a data file, exporting -
    refuses the same shapes, and refuses them before a parser is handed the
    model file and fails with an error of its own about the same declaration.
    """
    text = Path(path).read_text(encoding="utf-8")
    try:
        raw = yaml.load(text, Loader=_RejectDuplicateKeys)
    except MalformedConfigError as exc:
        # The loader cannot name the file it was handed a string from.
        raise MalformedConfigError(f"{path} {exc}") from exc
    if not isinstance(raw, dict):
        raise MalformedConfigError(
            f"{path} holds {type(raw).__name__}, not a mapping of set and parameter names"
        )
    for name, spec in raw.items():
        if not isinstance(spec, dict):
            raise MalformedConfigError(
                f"{name} is {type(spec).__name__}, not a mapping declaring a type"
            )
    for name, spec in raw.items():
        declared = spec.get("type")
        if declared not in (SET, PARAM, RESULT):
            raise MalformedConfigError(
                f"{name} declares type {declared!r}; expected one of {SET!r}, "
                f"{PARAM!r} or {RESULT!r}. An entry with any other type would be "
                f"read by nothing and the model would load without it."
            )

    sets = tuple(sorted(name for name, spec in raw.items() if spec.get("type") == SET))
    reject_a_configuration_missing_a_structural_set(set(sets), path)
    reject_a_set_this_package_does_not_model(set(sets), path)

    parameters: dict[str, ParameterSpec] = {}
    lossy: set[str] = set()
    for name, spec in raw.items():
        if spec.get("type") != PARAM:
            continue
        if "indices" not in spec:
            raise MalformedConfigError(f"parameter {name} declares no indices")
        indices = tuple(spec["indices"])
        _reject_repeated_index_sets(name, indices)
        if _drops_an_index_position(name, indices):
            lossy.add(name)
        # A configuration that states no default takes the registry's. Where
        # neither states one there is nothing to fill a sparse source with, and
        # inventing zero would put a number nobody chose into the model.
        stated = spec.get("default")
        if stated is None:
            stated = default_for_param(name)
        if stated is None:
            raise MissingDefaultError(
                f"{name} states no default and the registry declares none, so there "
                f"is no value to use for the years a sparse source leaves out."
            )
        parameters[name] = ParameterSpec(name=name, indices=indices, default=float(stated))

    reject_a_parameter_indexed_by_an_undeclared_set(
        set(sets), {name: spec.indices for name, spec in parameters.items()}, path
    )
    return OsemosysConfig(sets=sets, parameters=parameters, lossy_parameters=frozenset(lossy))
