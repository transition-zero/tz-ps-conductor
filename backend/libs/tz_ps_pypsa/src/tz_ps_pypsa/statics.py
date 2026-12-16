import logging
import math
from collections import Counter
from collections.abc import Iterator, Mapping, Sequence
from itertools import chain
from typing import Any, NamedTuple

import numpy as np
import numpy.typing as npt
import pandas as pd
from pydantic import ValidationError
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    Inconsistency,
    InvalidNetworkFileError,
    LocatedMessage,
    NetworkFileWarning,
    NetworkModel,
    StructuredTimestepsError,
    ValueKind,
    list_negative_capacities,
)
from tz_ps_models.network_import import (
    IMPORT_WORDS_BEYOND_THE_CAP,
    KeptProblems,
    PassOutcome,
    build_refused_component_problems,
    build_required_value_problems,
    build_structured_timesteps_problem,
)
from tz_ps_models.validation_summary import build_validation_summary

from tz_ps_pypsa._constants import FRAMEWORK_NAME
from tz_ps_pypsa.component_names import (
    build_groups_with_stripped_names,
    find_name_changes,
    log_name_changes,
)
from tz_ps_pypsa.conductor_import import import_derived_values, import_description
from tz_ps_pypsa.constraint_import import import_constraints
from tz_ps_pypsa.invalid_values import (
    find_invalid_fields,
    find_missing_fields,
    log_value_left_out,
    show_value,
)
from tz_ps_pypsa.models import parse_component
from tz_ps_pypsa.piecewise import import_curves
from tz_ps_pypsa.registry import build_standard_type_table
from tz_ps_pypsa.snapshot_weightings import import_snapshot_weightings

logger = logging.getLogger(__name__)


def _get_name(pypsa_object: Any, label: str, attribute: str = "name") -> str:
    name = getattr(pypsa_object, attribute, None)
    if name is None or not isinstance(name, str):
        raise TypeError(f"The {label} must have a '{attribute}' property returning a string.")
    return name


def _get_dataframe(pypsa_object: Any, attribute: str, label: str) -> pd.DataFrame:
    dataframe = getattr(pypsa_object, attribute, None)
    if dataframe is None or not isinstance(dataframe, pd.DataFrame):
        raise TypeError(f"The {label} must have a '{attribute}' property returning a DataFrame.")
    return dataframe


def _build_component_defaults(components: Any, component_type: str) -> dict[str, Any]:
    declared = _get_dataframe(components, "defaults", component_type)
    if "status" in declared.columns:
        declared = declared[declared["status"] != "Output"]
    return {
        row[0]: row[1] for row in declared[["default"]].itertuples(index=True) if row[0] != "name"
    }


def _as_python_scalar(value: Any) -> Any:
    """Turn a numpy scalar type (e.g. np.float64, np.int64, np.bool_) to native
    Python scalars, since ComponentModel only accepts bool | int | float | str."""
    item = getattr(value, "item", None)
    return item() if callable(item) else value


def _is_scalar_equal(left: Any, right: Any) -> bool:
    """NaN-aware scalar equality: both NaN -> equal, one NaN -> not equal, else
    compare through _as_python_scalar."""
    left_absent, right_absent = pd.isna(left), pd.isna(right)
    if left_absent or right_absent:
        return bool(left_absent and right_absent)
    return bool(_as_python_scalar(left) == _as_python_scalar(right))


def _build_declared_attributes(components: Any, component_type: str) -> frozenset[str]:
    """Every attribute the framework declares, outputs included.

    Separate from ``_build_component_defaults``, which drops outputs: a declared
    output is missing from the defaults and would otherwise read as undeclared.
    """
    return frozenset(_get_dataframe(components, "defaults", component_type).index)


def _build_undeclared_columns(statics: pd.DataFrame, declared: frozenset[str]) -> tuple[str, ...]:
    """Static columns the framework declares nothing about, input or output.

    A fork of the framework, or a newer version, writes its own input columns into
    the file. The metadata build walks the declared defaults, so such a column is
    never considered and its values were dropped without appearing as an omission.
    """
    return tuple(column for column in statics.columns if column not in declared)


def _log_case_clashes(
    undeclared: tuple[str, ...], declared: frozenset[str], component_type: str
) -> None:
    """Say when an undeclared column differs from a declared one only by case.

    Both are kept: the framework keeps them as separate columns too, and nothing here
    can tell a mis-spelling of a declared attribute from a quantity of its own that
    happens to collide. But `list_attribute_names` does not name what is in `unmapped`, so
    without this the split is invisible to the caller who most needs it.
    """
    by_tidied = {name.lower(): name for name in declared}
    for column in undeclared:
        declared_spelling = by_tidied.get(column.lower())
        if declared_spelling is None:
            continue
        logger.warning(
            "The registry declares %r, which differs from this spelling only by case. The "
            "declared spelling is stored as an attribute, and this one is kept in `unmapped`",
            declared_spelling,
            extra=NetworkFileWarning.build_log_extra(component_type, attribute=column),
        )


class _RowFault(NamedTuple):
    """The first row a column read could not type, and what reading it raised."""

    position: int
    failure: Exception


class _UnmappedValues(NamedTuple):
    held: list[dict[str, Any]]
    unstorable: list[list[tuple[str, Any]]]
    fault: _RowFault | None


class _RowValues(NamedTuple):
    """What each row of a static frame holds of its own, one mapping for each row in frame
    order and an empty one for each row this pass builds no component from."""

    attributes: list[dict[str, Any]]
    """The declared attributes whose value is not the framework's default."""

    unmapped: list[dict[str, Any]]
    """The columns the framework declares nothing about."""

    unstorable: list[list[tuple[str, Any]]]
    """Each column and value a component cannot hold, for the row that holds it. Said out
    loud by the row loop as it reaches each row, so a row the loop never reaches draws no
    warning."""

    fault: _RowFault | None = None
    """The first row no column read could type, where one of them could not.

    The caller builds the rows before it and then reports the fault, so a cell the reader
    cannot type does not take the problems of the rows before it with it.
    """


def _build_row_values(
    statics: pd.DataFrame,
    defaults: Mapping[str, Any],
    undeclared: Sequence[str],
    names_to_keep: set[str] | None,
) -> _RowValues:
    built = _build_built_rows_mask(statics, names_to_keep)
    attributes, fault = _build_attributes_by_row(
        statics, _list_mapped_fields(statics, defaults), defaults, built
    )
    unmapped = _build_unmapped_by_row(statics, undeclared, built)
    return _RowValues(
        attributes,
        unmapped.held,
        unmapped.unstorable,
        _find_the_earlier_fault(fault, unmapped.fault),
    )


def _build_built_rows_mask(
    statics: pd.DataFrame, names_to_keep: set[str] | None
) -> npt.NDArray[np.bool_]:
    """Which rows this pass builds a component from. A row the type selection dropped, and
    a row with no name, are left out, so no value of theirs is read or reported."""
    wanted = [
        not _has_no_name(name) and (names_to_keep is None or name in names_to_keep)
        for name in statics.index
    ]
    return np.array(wanted, dtype=bool)


def _list_mapped_fields(statics: pd.DataFrame, defaults: Mapping[str, Any]) -> list[str]:
    """The declared attributes a row holds under their own name. ``itertuples`` renames a
    column that is not a Python identifier to a positional ``_1``, so a row never held
    such a column under the name the registry declares."""
    first = next(iter(statics.head(1).itertuples(index=True)), None)
    row_fields: frozenset[str] = frozenset(getattr(first, "_fields", ()))
    columns = frozenset(statics.columns)
    return [field for field in defaults if field in columns and field in row_fields]


def _get_first_column(statics: pd.DataFrame, name: str) -> pd.Series:
    """The column of that name, and the first of them where the frame holds two.

    ``statics[name]`` answers a frame for a name held twice, which no read here can take.
    The first is the one a row held under that name before this reader worked by column.
    """
    held = statics[name]
    return held.iloc[:, 0] if isinstance(held, pd.DataFrame) else held


def _build_attributes_by_row(
    statics: pd.DataFrame,
    fields: Sequence[str],
    defaults: Mapping[str, Any],
    built: npt.NDArray[np.bool_],
) -> tuple[list[dict[str, Any]], _RowFault | None]:
    held: list[dict[str, Any]] = [{} for _ in range(len(statics))]
    fault: _RowFault | None = None
    for field in fields:
        values = _get_first_column(statics, field)
        read = _build_non_default_mask(values, defaults[field], built)
        fault = _find_the_earlier_fault(fault, read.fault)
        for position, value in _iterate_values_at(values, read.mask):
            held[position][field] = value
    return held, fault


def _find_the_earlier_fault(held: _RowFault | None, found: _RowFault | None) -> _RowFault | None:
    if found is None:
        return held
    if held is None or found.position < held.position:
        return found
    return held


class _ColumnRead(NamedTuple):
    mask: npt.NDArray[np.bool_]
    fault: _RowFault | None


def _build_non_default_mask(
    values: pd.Series, default: Any, built: npt.NDArray[np.bool_]
) -> _ColumnRead:
    """``_is_scalar_equal`` negated, over the whole column at once, and False for a row no
    component comes from.

    A column that holds anything but numbers goes cell by cell, because a cell holding a
    list is a fault no pass of this rung types: ``pd.isna`` answers an array for one, and
    a truth test on that raises. The walk stops at that cell and names its row.

    A nullable dtype such as ``Float64`` answers ``pd.NA`` where a value is absent, and
    ``fillna`` reads that as not the default, which sends the row to the path the
    framework's own check then leaves the value out of.
    """
    if not pd.api.types.is_numeric_dtype(values):
        return _build_mask_cell_by_cell(values, default, built)
    if _is_missing(default):
        return _ColumnRead(~values.isna().to_numpy() & built, None)
    if _is_beyond_the_exact_integers(values, default):
        return _build_mask_cell_by_cell(values, default, built)
    compared = (_as_float64_when_narrower(values) == default).fillna(False)
    return _ColumnRead(~np.asarray(compared, dtype=bool) & built, None)


_LARGEST_EXACT_FLOAT_INTEGER = 2**53
"""Above this an integer has no 64-bit float of its own, so two integers one apart share
one float."""


def _is_beyond_the_exact_integers(values: pd.Series, default: Any) -> bool:
    """Whether an integer column must be compared cell by cell.

    A comparison of an integer column against a float default takes both to float, which
    reads a value one apart from a default this large as equal to it. Python's own
    comparison, which the cell walk makes, is exact.
    """
    if getattr(_read_backing_dtype(values), "kind", "") not in "iu":
        return False
    return isinstance(default, float) and abs(default) >= _LARGEST_EXACT_FLOAT_INTEGER


def _read_backing_dtype(values: pd.Series) -> Any:
    """The numpy dtype behind the column's own, which a nullable or sparse dtype wraps."""
    dtype: Any = values.dtype
    return getattr(dtype, "numpy_dtype", getattr(dtype, "subtype", dtype))


def _as_float64_when_narrower(values: pd.Series) -> pd.Series:
    """A float narrower than 64 bits compared against a 64-bit default takes the narrower
    width, which reads a value that differs from the default as equal to it.

    A sparse dtype is read by the dtype behind it, so a narrow sparse float is widened to
    a dense ``Float64`` too.
    """
    dtype: Any = values.dtype
    backing: Any = _read_backing_dtype(values)
    if getattr(backing, "kind", "") != "f" or getattr(backing, "itemsize", 8) >= 8:
        return values
    return values.astype(
        "Float64" if isinstance(dtype, pd.api.extensions.ExtensionDtype) else "float64"
    )


def _build_mask_cell_by_cell(
    values: pd.Series, default: Any, built: npt.NDArray[np.bool_]
) -> _ColumnRead:
    wanted = np.zeros(len(values), dtype=bool)
    for position, value in enumerate(values):
        if not built[position]:
            continue
        try:
            wanted[position] = not _is_scalar_equal(value, default)
        except (ValueError, TypeError) as failure:
            return _ColumnRead(wanted, _RowFault(position, failure))
    return _ColumnRead(wanted, None)


def _iterate_values_at(
    values: pd.Series, wanted: npt.NDArray[np.bool_]
) -> Iterator[tuple[int, Any]]:
    positions = np.flatnonzero(wanted)
    taken = (_as_python_scalar(value) for value in values.iloc[positions])
    return zip(positions.tolist(), taken, strict=True)


def _build_unmapped_by_row(
    statics: pd.DataFrame,
    undeclared: Sequence[str],
    built: npt.NDArray[np.bool_],
) -> _UnmappedValues:
    """The values of the columns the framework declares nothing about.

    Carried in the component's ``unmapped`` field rather than as attributes: a
    generated model forbids attributes outside its registry, so putting them in the
    body would drop the component to a generic model and trade typed validation for
    the values being kept. Text and numbers travel the same way, because a framework's
    own columns are not all numeric.

    Read out of the frame by column name, never off the row tuple: ``itertuples``
    renames a column that is not a Python identifier to a positional ``_1``, and an
    undeclared column is precisely where a name like ``x-coord`` turns up.
    """
    held: list[dict[str, Any]] = [{} for _ in range(len(statics))]
    unstorable: list[list[tuple[str, Any]]] = [[] for _ in range(len(statics))]
    fault: _RowFault | None = None
    for column in undeclared:
        read = _build_held_values(_get_first_column(statics, column), built)
        fault = _find_the_earlier_fault(fault, read.fault)
        for position, value in read.values:
            if ComponentModel.is_metadata_value(value):
                held[position][column] = value
            else:
                unstorable[position].append((column, value))
    return _UnmappedValues(held, unstorable, fault)


class _HeldValues(NamedTuple):
    values: list[tuple[int, Any]]
    fault: _RowFault | None


def _build_held_values(values: pd.Series, built: npt.NDArray[np.bool_]) -> _HeldValues:
    """Every value the column holds for a row a component comes from, by position.

    A cell holding an array of more than one value is a fault no pass of this rung types:
    ``item`` refuses it. The walk stops at that cell and names its row.
    """
    held: list[tuple[int, Any]] = []
    wanted = ~values.isna().to_numpy() & built
    for position in np.flatnonzero(wanted).tolist():
        try:
            held.append((position, _as_python_scalar(values.iloc[position])))
        except (ValueError, TypeError) as failure:
            return _HeldValues(held, _RowFault(position, failure))
    return _HeldValues(held, None)


def _log_every_unstorable_value(
    unstorable: Sequence[tuple[str, Any]], component_type: str, component_name: str
) -> None:
    """In column order, because the cap on how many words the user is given takes the
    first of them."""
    for column, value in sorted(unstorable, key=lambda found: found[0]):
        _log_unstorable_value(value, component_type, component_name, column)


def _log_unstorable_value(
    value: Any, component_type: str, component_name: str, column: str
) -> None:
    """The field holds scalars, so a date or an array cannot travel in it. Said out loud
    rather than dropped quietly - and skipped rather than left to fail validation, because
    the generic fallback validates this field too and would raise from inside its own
    handler, failing the whole file."""
    logger.warning(
        "The value is a %s, which a component cannot hold, so it was not imported",
        type(value).__name__,
        extra=NetworkFileWarning.build_log_extra(component_type, component_name, column),
    )


def _is_missing(value: Any) -> bool:
    """Whether a scalar is absent. ``pd.isna`` answers element-wise for a list or an
    array, and a truth test on that raises rather than answering."""
    absent = pd.isna(value)
    return bool(absent) if isinstance(absent, bool) or getattr(absent, "ndim", 0) == 0 else False


def _has_no_name(component_name: Any) -> bool:
    """A row identified by nothing. PyPSA writes one as its placeholder for "unset":
    a Carrier named ``""`` is what ``carrier=""`` on a Load refers to."""
    return str(component_name).strip() == ""


def _log_unnamed_row(
    row: Any,
    component_type: str,
    defaults: dict[str, Any],
    populated_undeclared: list[str],
) -> None:
    """Say what skipping an unnamed row cost, and only raise your voice if it cost
    something. Such a row usually holds nothing but defaults, so warning every time
    would train the reader to ignore the one that does hold a value."""
    carried = sorted(
        [field for field, default in defaults.items() if _is_non_default(row, field, default)]
        + populated_undeclared
    )
    if not carried:
        logger.info("skipped a %s row with no name; it held no values of its own", component_type)
        return
    logger.warning(
        "The file holds a row with no name, so it was skipped, losing the %s it held: a "
        "component needs a name",
        ", ".join(repr(field) for field in carried),
        extra=NetworkFileWarning.build_log_extra(component_type),
    )


def _is_non_default(component: Any, field: str, default: Any) -> bool:
    if not hasattr(component, field):
        return False

    return not _is_scalar_equal(getattr(component, field), default)


def _is_edited_type(
    instance_row: Any,
    standard_row: Any,
    shared_columns: list[Any],
    instance_only_columns: list[Any],
) -> bool:
    """A standard-named row is edited if a shared column differs from the
    standard, or an instance-only column carries a non-null (user-set) value."""
    if any(
        not _is_scalar_equal(instance_row.get(column), standard_row.get(column))
        for column in shared_columns
    ):
        return True
    return any(not pd.isna(instance_row.get(column)) for column in instance_only_columns)


def build_type_names_to_keep(
    instance_table: pd.DataFrame,
    standard_table: pd.DataFrame,
    referenced_names: set[str],
) -> set[str]:
    """Return the subset of instance_table's index to store.

    Keep a type if it is referenced, user-added (absent from the standard table),
    or an edited version of a standard type. Unreferenced, unchanged standard
    types are dropped completely.

    "Edited" is assessed over the columns both tables share (a differing shared
    value), plus any instance-only column carrying a non-null value (a user
    customisation the standard schema has no place for). A column the standard
    has but the instance lacks is a schema difference, not a per-row edit, so it
    is ignored -- otherwise a standard type would be wrongly retained.
    """
    standard_index = standard_table.index
    shared_columns = [
        column for column in standard_table.columns if column in instance_table.columns
    ]
    instance_only_columns = [
        column for column in instance_table.columns if column not in standard_table.columns
    ]
    keep: set[str] = set()
    for name in instance_table.index:
        if name in referenced_names or name not in standard_index:
            keep.add(name)
            continue
        if _is_edited_type(
            instance_table.loc[name],
            standard_table.loc[name],
            shared_columns,
            instance_only_columns,
        ):
            keep.add(name)
    return keep


# Which owning component's `type` column references which type component.
_TYPE_REFERENCE_SOURCES = {"Line": "LineType", "Transformer": "TransformerType"}
# What pydantic calls a discriminated union tag it does not declare.
_NO_SUCH_COMPONENT_TYPE = "union_tag_invalid"
# The type components themselves, derived so there is one source of truth. Public
# because the file readers need the same pair: PyPSA ships these two tables populated
# in every network, so their presence says nothing about what a file actually holds.
STANDARD_TYPE_COMPONENTS = tuple(_TYPE_REFERENCE_SOURCES.values())


def _build_referenced_type_names(network_components: Any) -> dict[str, set[str]]:
    """Map each type component to the names its owner references, e.g.
    {"LineType": {...}, "TransformerType": {...}}.

    Purely defensive: this runs BEFORE the main loop's validation, so it must
    never raise on a malformed group - it just contributes no names.
    """
    referenced: dict[str, set[str]] = {name: set() for name in _TYPE_REFERENCE_SOURCES.values()}
    for components in network_components:
        name = getattr(components, "name", None)
        target = _TYPE_REFERENCE_SOURCES.get(name) if isinstance(name, str) else None
        if target is None:
            continue
        static = getattr(components, "static", None)
        if not isinstance(static, pd.DataFrame) or "type" not in static.columns:
            continue
        referenced[target].update(
            str(value) for value in static["type"].dropna() if str(value) != ""
        )
    return referenced


class _BuiltComponent(NamedTuple):
    component: ComponentModel | None = None
    problems: tuple[LocatedMessage, ...] = ()


class _StaticRows(NamedTuple):
    """The curve pass skips a refused row, whose refusal is answered already and which
    has no component to carry a curve."""

    imported: PassOutcome
    refused_components: frozenset[ComponentKey]


def _import_statics(
    base_model: NetworkModel,
    statics: pd.DataFrame,
    defaults: dict[str, Any],
    declared: frozenset[str],
    component_type: str,
    names_to_keep: set[str] | None,
) -> _StaticRows:
    """Build a component per selected static row, add it to the model, and answer the
    problems of each row the framework refused.

    `names_to_keep` is None for ordinary components (keep every row) and a name
    set for LineType/TransformerType (keep only the classified rows).
    """
    kept = KeptProblems(IMPORT_WORDS_BEYOND_THE_CAP)
    refused: set[ComponentKey] = set()
    undeclared = _build_undeclared_columns(statics, declared)
    _log_case_clashes(undeclared, declared, component_type)
    rows = _build_row_values(statics, defaults, undeclared, names_to_keep)
    try:
        for position, component in enumerate(statics.itertuples(index=True)):
            if rows.fault is not None and position == rows.fault.position:
                break
            component_name = component[0]
            ## Drop rows build_type_names_to_keep did not select.
            if names_to_keep is not None and component_name not in names_to_keep:
                continue
            if _has_no_name(component_name):
                # By position: an unnamed row's index label is not a safe lookup key.
                populated_undeclared = [
                    column
                    for column in undeclared
                    if not _is_missing(statics.iloc[position][column])
                ]
                _log_unnamed_row(component, component_type, defaults, populated_undeclared)
                continue

            ## Build and validate a component
            _log_every_unstorable_value(
                rows.unstorable[position], component_type, str(component_name)
            )
            metadata = rows.attributes[position]
            metadata["name"] = component_name
            metadata["component_type"] = component_type
            metadata["unmapped"] = rows.unmapped[position]
            built = _build_component(metadata, component_type)
            if built.component is None:
                kept.add(built.problems)
                refused.add(ComponentKey(name=str(component_name), component_type=component_type))
                continue
            base_model.add_or_replace(built.component)
    except (ValueError, TypeError) as failure:
        # The entry function reads only these two as a fault in the file. A row that
        # raises one must not take the problems of the rows before it.
        return _StaticRows(PassOutcome(kept, failure), frozenset(refused))
    if rows.fault is not None:
        return _StaticRows(PassOutcome(kept, rows.fault.failure), frozenset(refused))
    return _StaticRows(PassOutcome(kept), frozenset(refused))


def _build_component(metadata: dict[str, Any], component_type: str) -> _BuiltComponent:
    try:
        return _BuiltComponent(component=parse_component(metadata))
    except ValidationError as refused:
        return _build_without_invalid_values(metadata, refused, component_type)


def _build_without_invalid_values(
    metadata: dict[str, Any], refused: ValidationError, component_type: str
) -> _BuiltComponent:
    """The component with each value the framework refused left unset, so a person can put
    it right in the editor. A component that cannot be built without one answers its
    problems instead, since the network could not hold it, and beside them what the
    untyped model refuses. A model validator of the typed model never runs on such a row.

    A refusal can name only some of the bad values, since a model validator runs once
    every field has passed and a port check stops at its first, so it rebuilds until no
    new field is refused. A rebuild refused at no field falls back to a generic component,
    which holds none of the values refused before it."""
    name = str(metadata["name"])
    invalid: dict[str, str] = {}
    latest = refused
    while True:
        missing = find_missing_fields(latest, component_type, invalid)
        if missing:
            required = build_required_value_problems(
                Inconsistency(
                    component_type,
                    name,
                    field,
                    f"The value {show_value(metadata[field])} is not valid, and the "
                    f"component cannot be built without it: {invalid[field]}",
                )
                for field in missing
            )
            kept = {field: value for field, value in metadata.items() if field not in invalid}
            return _BuiltComponent(
                problems=required + _build_untyped_problems(kept, component_type)
            )
        found = find_invalid_fields(latest, component_type, metadata)
        kept = {field: value for field, value in metadata.items() if field not in found | invalid}
        if found.keys() <= invalid.keys():
            built = _build_generic_component(kept, latest, component_type)
            break
        invalid = found | invalid
        try:
            built = _BuiltComponent(component=parse_component(kept))
            break
        except ValidationError as again:
            latest = again
    if built.component is None:
        return built
    for field, reason in invalid.items():
        log_value_left_out(component_type, name, field, metadata[field], reason)
    return built


def _build_untyped_problems(
    metadata: dict[str, Any], component_type: str
) -> tuple[LocatedMessage, ...]:
    """What the untyped model refuses in a row, such as its name, which a refusal at a
    required field holds but does not report."""
    try:
        ComponentModel(**metadata)
    except ValidationError as refused:
        return build_refused_component_problems(refused, component_type, str(metadata["name"]))
    return ()


def _build_registry_refusal(refused: ValidationError) -> str:
    """Why the registry refused the row. A tag the registry does not know is said in the
    reader's own words, because pydantic's text names the type and lists every type it
    declares."""
    if any(error["type"] == _NO_SUCH_COMPONENT_TYPE for error in refused.errors()):
        return "the registry declares no component type of this name"
    return "; ".join(
        f"{'.'.join(str(part) for part in error['loc'])}: {error['msg']}"
        for error in refused.errors()
    )


def _build_generic_component(
    metadata: dict[str, Any], refused: ValidationError, component_type: str
) -> _BuiltComponent:
    name = str(metadata["name"])
    try:
        component = ComponentModel(**metadata)
    except ValidationError as again:
        return _BuiltComponent(
            problems=build_refused_component_problems(again, component_type, name)
        )
    # A row the registry cannot validate is stored as a generic component rather than
    # failing the import, so a registry gap costs one component's typing instead of the
    # whole file. It is a gap either way, so say so: the projection check counts these
    # after the fact, and this is the only signal anyone importing a file in earnest
    # would see.
    logger.warning(
        "The component did not validate against the registry and was stored as a generic "
        "component: %s",
        _build_registry_refusal(refused),
        extra=NetworkFileWarning.build_log_extra(component_type, name),
    )
    return _BuiltComponent(component=component)


def _log_negative_capacities(model: NetworkModel) -> None:
    for component in model.components:
        for negative in list_negative_capacities(component):
            logger.warning(
                "%s",
                negative.message,
                extra=NetworkFileWarning.build_log_extra(
                    negative.component_type, negative.name, negative.attribute
                ),
            )


def _log_non_finite_values(model: NetworkModel) -> None:
    """One line for each type and attribute, however many components hold such a value."""
    counts: Counter[tuple[str, str]] = Counter()
    for component in model.components:
        for attribute, value in chain(component.metadata.items(), component.unmapped.items()):
            if isinstance(value, float) and not math.isfinite(value):
                counts[component.component_type, attribute] += 1
        for parameter in component.parameters:
            if parameter.value_kind is not ValueKind.CURVE:
                counts[component.component_type, parameter.attribute] += int(
                    np.count_nonzero(~np.isfinite(parameter.values))
                )
    for (component_type, attribute), count in sorted(counts.items()):
        if count:
            logger.warning(
                "%s not finite (NaN or infinite). The import kept %s.",
                "1 value is" if count == 1 else f"{count} values are",
                "it" if count == 1 else "them",
                extra=NetworkFileWarning.build_log_extra(component_type, attribute=attribute),
            )


def _build_network_components(pypsa_network: Any) -> tuple[Any, ...]:
    raw_components = getattr(pypsa_network, "components", None)
    if raw_components is None:
        raise TypeError("The PyPSA.Network must have a 'components' property.")
    # Store the components because they are inspected once for type references and
    # then iterated again during import. Without this, a generator would be exhausted
    # by the first iteration and no components would be imported.
    network_components = tuple(raw_components)
    name_changes = find_name_changes(network_components)
    log_name_changes(name_changes)
    return build_groups_with_stripped_names(network_components, name_changes)


def _find_imported_component_type(components: Any) -> str | None:
    """The type of a group whose rows this pass imports, or None for one it skips: a group
    with no rows, or SubNetwork, which a solve's output wholly derives."""
    is_empty = getattr(components, "empty", None)
    if is_empty is None or not isinstance(is_empty, bool):
        raise TypeError("The PyPSA.Components must have an 'empty' boolean property.")
    if is_empty:
        return None
    component_type = _get_name(components, "PyPSA.Components", "name")
    return None if component_type == "SubNetwork" else component_type


def _import_one_component_group(
    base_model: NetworkModel,
    components: Any,
    component_type: str,
    referenced: dict[str, set[str]],
) -> PassOutcome:
    defaults = _build_component_defaults(components, component_type)
    declared = _build_declared_attributes(components, component_type)
    statics = _get_dataframe(components, "static", component_type)

    ## For LineType/TransformerType, keep only referenced or user-defined rows.
    names_to_keep: set[str] | None = None
    if component_type in STANDARD_TYPE_COMPONENTS:
        names_to_keep = build_type_names_to_keep(
            statics,
            build_standard_type_table(component_type),
            referenced.get(component_type, set()),
        )

    rows = _import_statics(base_model, statics, defaults, declared, component_type, names_to_keep)
    if rows.imported.stopped_by is None:
        import_curves(base_model, components, component_type, rows.refused_components)
    return rows.imported


def _import_series(
    base_model: NetworkModel, pypsa_network: Any, network_components: tuple[Any, ...]
) -> PassOutcome:
    # Attach per-timestep series after the statics exist (a parameter is
    # rejected unless its component is already present). Imported lazily to
    # keep dynamics.py's import of this module one-directional.
    from tz_ps_pypsa.dynamics import find_timesteps, import_dynamics
    from tz_ps_pypsa.results import import_results

    series = import_dynamics(base_model, pypsa_network, network_components)
    if series.stopped_by is None:
        import_snapshot_weightings(base_model, pypsa_network)
        # After the weightings: a change to one drops the results the file carried.
        import_results(base_model, pypsa_network, network_components, find_timesteps(pypsa_network))
    return series


def _build_untyped_refusal(
    problems: list[LocatedMessage], failure: Exception
) -> InvalidNetworkFileError:
    """The problems already found, and the words of the fault that stopped the step. A
    pydantic refusal is written in the stripped form, because its own text carries a URL
    and the value it refused."""
    detail = (
        build_validation_summary(failure) if isinstance(failure, ValidationError) else str(failure)
    )
    logger.warning(
        "the PyPSA import stopped at an error it reports as no problem of its own, after "
        "finding %d problem(s)",
        len(problems),
        exc_info=failure,
    )
    return InvalidNetworkFileError(problems, detail)


_DROP_THE_INVESTMENT_PERIODS = (
    "The file's snapshots carry an investment period as well as a timestep. Write them as "
    "one flat list of timesteps, which drops the investment periods, then import the file "
    "again. Conductor does not yet solve PyPSA models with more than one investment period."
)


def _build_structured_timesteps_problem(
    pypsa_network: Any, structured: StructuredTimestepsError
) -> LocatedMessage:
    if isinstance(pypsa_network.snapshots, pd.MultiIndex):
        return build_structured_timesteps_problem(str(structured), _DROP_THE_INVESTMENT_PERIODS)
    return build_structured_timesteps_problem(str(structured))


def import_pypsa_network(pypsa_network: Any, *, name: str | None = None) -> NetworkModel:
    # Imported lazily to keep that module's import of this one one-directional.
    from tz_ps_pypsa.stochastic_scenario_import import (
        find_scenario_weights,
        import_stochastic_network,
    )

    weights = find_scenario_weights(pypsa_network)
    if weights is None:
        return _import_one_network(pypsa_network, name)
    return import_stochastic_network(
        pypsa_network, weights, lambda scenario: _import_one_network(scenario, name)
    )


def _import_one_network(pypsa_network: Any, name: str | None) -> NetworkModel:
    if name is None:
        name = _get_name(pypsa_network, "PyPSA.Network")
    base_model = NetworkModel(name=name, framework_name=FRAMEWORK_NAME)
    network_components = _build_network_components(pypsa_network)
    referenced = _build_referenced_type_names(network_components)

    kept = KeptProblems(IMPORT_WORDS_BEYOND_THE_CAP)
    try:
        for components in network_components:
            component_type = _find_imported_component_type(components)
            if component_type is None:
                continue
            group = _import_one_component_group(base_model, components, component_type, referenced)
            kept.add_kept(group.kept)
            if group.stopped_by is not None:
                raise group.stopped_by
        series = _import_series(base_model, pypsa_network, network_components)
        kept.add_kept(series.kept)
        if series.stopped_by is not None:
            raise series.stopped_by
    except StructuredTimestepsError as structured:
        # Every series would look misaligned against a time axis the network could not
        # take, so the step stops here with the problems it already found.
        kept.add_first(_build_structured_timesteps_problem(pypsa_network, structured))
        raise InvalidNetworkFileError(kept.list_problems()) from structured
    except (ValueError, TypeError) as failure:
        # Only the types the import job already reads as a file fault. Anything else is a
        # defect in this reader, which the job records as unknown and logs with its
        # traceback.
        problems = kept.list_problems()
        if not problems:
            raise
        raise _build_untyped_refusal(problems, failure) from failure

    meta = getattr(pypsa_network, "meta", None)
    import_description(base_model, meta)
    import_derived_values(base_model, meta)
    import_constraints(base_model, meta)
    _log_negative_capacities(base_model)
    problems = kept.list_problems()
    if problems:
        raise InvalidNetworkFileError(problems)
    _log_non_finite_values(base_model)
    return base_model
