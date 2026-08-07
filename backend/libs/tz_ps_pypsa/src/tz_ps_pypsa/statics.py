from typing import Any

import numpy as np
import pandas as pd
from pydantic import ValidationError
from tz_ps_models import ComponentModel, NetworkModel

from tz_ps_pypsa._constants import FRAMEWORK_NAME
from tz_ps_pypsa.models import create_component


def _get_name(pypsa_object: Any, label: str, attribute: str = "name") -> str:
    """Helper method to safely get a name from an object."""
    name = getattr(pypsa_object, attribute, None)
    if name is None or not isinstance(name, str):
        raise TypeError(f"The {label} must have a '{attribute}' property returning a string.")
    return name


def _get_dataframe(pypsa_object: Any, attribute: str, label: str) -> pd.DataFrame:
    """Helper method to safely get a dataframe from an object."""
    df_result = getattr(pypsa_object, attribute, None)
    if df_result is None or not isinstance(df_result, pd.DataFrame):
        raise TypeError(f"The {label} must have a '{attribute}' property returning a DataFrame.")
    return df_result


def _read_component_defaults(components: Any, component_type: str) -> dict[str, Any]:
    """Helper method to safely read the default values from a components table"""
    defaults_df = _get_dataframe(components, "defaults", component_type)
    if "status" in defaults_df.columns:
        defaults_df = defaults_df[defaults_df["status"] != "Output"]
    defaults = {
        t[0]: t[1] for t in defaults_df[["default"]].itertuples(index=True) if t[0] != "name"
    }
    return defaults


def _to_python_scalar(value: Any) -> Any:
    """Coerce numpy scalar types (e.g. np.float64, np.int64, np.bool_) to native
    Python scalars, since ComponentModel only accepts bool | int | float | str."""
    item = getattr(value, "item", None)
    python_scalar = item() if callable(item) else value

    if isinstance(python_scalar, float):
        if np.isnan(python_scalar):
            return "NaN"
        elif np.isinf(python_scalar):
            return "Infinity" if python_scalar > 0 else "-Infinity"

    return python_scalar


def _scalars_equal(a: Any, b: Any) -> bool:
    """NaN-aware scalar equality: both NaN -> equal, one NaN -> not equal, else
    compare via _to_python_scalar. Checks raw values first so pd.isna() sees a
    real NaN before _to_python_scalar stringifies it."""
    a_na, b_na = pd.isna(a), pd.isna(b)
    if a_na or b_na:
        return bool(a_na and b_na)
    return bool(_to_python_scalar(a) == _to_python_scalar(b))


def _check_non_default(meta: Any, field: str, default: Any) -> bool:
    if not hasattr(meta, field):
        return False

    return not _scalars_equal(getattr(meta, field), default)


def _is_edited_type(
    instance_row: Any,
    standard_row: Any,
    shared_cols: list[Any],
    instance_only_cols: list[Any],
) -> bool:
    """A standard-named row is edited if a shared column differs from the
    standard, or an instance-only column carries a non-null (user-set) value."""
    if any(not _scalars_equal(instance_row.get(col), standard_row.get(col)) for col in shared_cols):
        return True
    return any(not pd.isna(instance_row.get(col)) for col in instance_only_cols)


def classify_types(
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
    shared_cols = [c for c in standard_table.columns if c in instance_table.columns]
    instance_only_cols = [c for c in instance_table.columns if c not in standard_table.columns]
    keep: set[str] = set()
    for name in instance_table.index:
        if name in referenced_names or name not in standard_index:
            keep.add(name)
            continue
        if _is_edited_type(
            instance_table.loc[name], standard_table.loc[name], shared_cols, instance_only_cols
        ):
            keep.add(name)
    return keep


# Which owning component's `type` column references which type component.
_TYPE_REF_SOURCES = {"Line": "LineType", "Transformer": "TransformerType"}
# The type components themselves, derived so there is one source of truth.
_STANDARD_TYPE_COMPONENTS = tuple(_TYPE_REF_SOURCES.values())
# Fallback standard table when a reference network exposes none for a type.
_EMPTY_TYPE_TABLE = pd.DataFrame()


def _collect_referenced_type_names(network_components: Any) -> dict[str, set[str]]:
    """Map each type component to the names its owner references, e.g.
    {"LineType": {...}, "TransformerType": {...}}.

    Purely defensive: this runs BEFORE the main loop's validation, so it must
    never raise on a malformed group - it just contributes no names.
    """
    referenced: dict[str, set[str]] = {t: set() for t in _TYPE_REF_SOURCES.values()}
    for components in network_components:
        name = getattr(components, "name", None)
        target = _TYPE_REF_SOURCES.get(name) if isinstance(name, str) else None
        if target is None:
            continue
        static = getattr(components, "static", None)
        if not isinstance(static, pd.DataFrame) or "type" not in static.columns:
            continue
        referenced[target].update(str(v) for v in static["type"].dropna() if str(v) != "")
    return referenced


def _build_standard_type_tables(pypsa_network: Any) -> dict[str, pd.DataFrame]:
    """Reconstruct the installed PyPSA's standard type tables from a fresh
    network of the SAME class. Keeps tz_ps_pypsa free of a pypsa import: the
    class comes from the object handed to us at runtime."""
    try:
        reference = type(pypsa_network)()
    except Exception as exc:
        raise TypeError(
            "Could not build a standard reference network from "
            f"{type(pypsa_network)!r}; expected a default-constructible PyPSA class."
        ) from exc
    reference_components = getattr(reference, "components", None)
    if reference_components is None:
        raise TypeError("The reference PyPSA network has no 'components' property.")
    tables: dict[str, pd.DataFrame] = {}
    for components in reference_components:
        name = getattr(components, "name", None)
        if name in _STANDARD_TYPE_COMPONENTS:
            tables[name] = _get_dataframe(components, "static", name)
    return tables


def _add_statics(
    base_model: NetworkModel,
    statics: pd.DataFrame,
    defaults: dict[str, Any],
    component_type: str,
    names_to_keep: set[str] | None,
) -> None:
    """Build a component per selected static row and add it to the model.

    `names_to_keep` is None for ordinary components (keep every row) and a name
    set for LineType/TransformerType (keep only the classified rows).
    """
    for component in statics.itertuples(index=True):
        component_name = component[0]
        ## Drop rows classify_types did not select.
        if names_to_keep is not None and component_name not in names_to_keep:
            continue
        metadata = {
            k: _to_python_scalar(getattr(component, k))
            for k, d in defaults.items()
            if _check_non_default(component, k, d)
        }

        ## Build and validate a component
        try:
            metadata["name"] = component_name
            metadata["component_type"] = component_type
            new_component: ComponentModel = create_component(metadata)
        except ValidationError:
            ## Fallback to generic if validation failed.
            ## Assumes that is a valid PyPSA object, so just store it.
            new_component = ComponentModel(**metadata)

        base_model.add_or_replace(new_component)


class PyPSAMethods:
    FRAMEWORK_NAME = FRAMEWORK_NAME

    @classmethod
    def import_pypsa_network(cls, pypsa_network: Any) -> NetworkModel:
        name = _get_name(pypsa_network, "PyPSA.Network")
        base_model = NetworkModel(
            name=name,
            framework_name=FRAMEWORK_NAME,
        )

        raw_components = getattr(pypsa_network, "components", None)
        if raw_components is None:
            raise TypeError("The PyPSA.Network must have a 'components' property.")
        # Store the components because they are inspected once for type references and
        # then iterated again during import. Without this, a generator would be exhausted
        # by the first iteration and no components would be imported.
        network_components = tuple(raw_components)

        ## Pre-pass for referenced type names; standard tables built lazily below.
        referenced = _collect_referenced_type_names(network_components)
        standard_tables: dict[str, pd.DataFrame] | None = None

        for components in network_components:
            ## Check if empty
            is_empty = getattr(components, "empty", None)
            if is_empty is None or not isinstance(is_empty, bool):
                raise TypeError("The PyPSA.Components must have an 'empty' boolean property.")
            if is_empty:
                continue

            component_type = _get_name(components, "PyPSA.Components", "name")

            ## Black list reading these types (SubNetwork is wholly Output-derived).
            if component_type == "SubNetwork":
                continue

            ## Build Defaults
            defaults = _read_component_defaults(components, component_type)

            ## Iterate over the components and add to NetworkModel
            statics = _get_dataframe(components, "static", component_type)

            ## For LineType/TransformerType, keep only referenced or user-defined rows.
            names_to_keep: set[str] | None = None
            if component_type in _STANDARD_TYPE_COMPONENTS:
                if standard_tables is None:
                    standard_tables = _build_standard_type_tables(pypsa_network)
                names_to_keep = classify_types(
                    statics,
                    standard_tables.get(component_type, _EMPTY_TYPE_TABLE),
                    referenced.get(component_type, set()),
                )

            _add_statics(base_model, statics, defaults, component_type, names_to_keep)

        # Attach per-timestep series after the statics exist (a parameter is
        # rejected unless its component is already present). Imported lazily to
        # keep dynamics.py's import of this module one-directional.
        from tz_ps_pypsa.dynamics import import_dynamics

        import_dynamics(base_model, pypsa_network, network_components)

        return base_model
