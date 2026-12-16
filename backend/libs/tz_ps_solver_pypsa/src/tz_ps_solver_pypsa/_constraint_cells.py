"""A custom constraint's expression built over the linopy model PyPSA made, as cells of
component × timestep aligned by name and timestep (decision 20 of the expressions design).
An input is worked out to numbers here, before the solve; a variable stays linear."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

import linopy
import numpy as np
import xarray as xr
from tz_ps_expressions import (
    COMPONENTS,
    TIME,
    Call,
    Comparison,
    Expression,
    LogicalNot,
    LogicalOperation,
    Negation,
    Number,
    Operation,
    Operator,
    Window,
    is_one_name,
)
from tz_ps_models import FailureReason
from tz_ps_models.expressions import (
    AttributeFacts,
    AttributeKind,
    Period,
    Quantity,
    Selection,
)
from tz_ps_models.snapshot_windows import UnreadableLabel, build_period_keys
from tz_ps_ports import SolveError
from tz_ps_pypsa.network_lookup import NetworkLookup

if TYPE_CHECKING:
    import pandas as pd
    import pypsa

NAME = "name"
SNAPSHOT = "snapshot"

Value = xr.DataArray | linopy.LinearExpression

_WEIGHTING = "generators"
"""The snapshot weighting PyPSA's own energy limits sum dispatch with."""

_FLOWS = {
    ("Link", "p0"): "p",
    ("Link", "p1"): "p",
    ("Line", "p0"): "s",
    ("Line", "p1"): "s",
    ("Transformer", "p0"): "s",
    ("Transformer", "p1"): "s",
}
"""PyPSA solves a link's flow as one variable, ``p``, which is ``p0``; ``p1`` is minus the
efficiency times it. A line's and a transformer's is ``s``, which is ``p0``; ``p1`` is minus
it."""

_PERIOD = "period"

_COLLAPSED: Mapping[str | None, tuple[str, ...]] = {
    None: (NAME, SNAPSHOT),
    COMPONENTS: (NAME,),
    TIME: (SNAPSHOT,),
}


@dataclass(frozen=True)
class Cells:
    value: Value
    component_types: Mapping[str, str]
    """The type of each component on the ``name`` dimension, in its order."""

    @property
    def has_components(self) -> bool:
        return NAME in self.value.dims


class CellBuilder:
    """Raises ``SolveError`` (``INVALID``) naming the constraint where a value cannot be
    built: a division by zero, an input that is not a number, or a form the check refuses."""

    def __init__(
        self,
        network: pypsa.Network,
        lookup: NetworkLookup,
        snapshots: pd.Index,
        constraint_name: str,
    ) -> None:
        self._network = network
        self._lookup = lookup
        self._snapshots = snapshots
        self._constraint_name = constraint_name
        self._weights = xr.DataArray(
            network.snapshot_weightings[_WEIGHTING].loc[snapshots].to_numpy(),
            coords={SNAPSHOT: snapshots},
            dims=SNAPSHOT,
        )

    def build(self, node: Expression) -> Cells:
        match node:
            case Number(value=value):
                return Cells(xr.DataArray(value), {})
            case Negation(operand=operand):
                built = self.build(operand)
                return Cells(-built.value, built.component_types)
            case Operation():
                return self._build_operation(node)
            case Call():
                return self._build_call(node)
            case Quantity():
                return self._build_quantity(node)
            case Selection() | Comparison() | LogicalOperation() | LogicalNot():
                raise self.build_error("does not resolve on PyPSA")

    def build_aligned(self, left: Cells, right: Cells) -> tuple[Cells, Cells]:
        """Both sides kept to the components both hold, in the left side's order."""
        if not (left.has_components and right.has_components):
            return left, right
        shared = [name for name in left.component_types if name in right.component_types]
        if not shared:
            raise self.build_error("aligns two sides that share no component")
        return _build_selected(left, shared), _build_selected(right, shared)

    def build_error(self, problem: str) -> SolveError:
        return SolveError(
            FailureReason.INVALID, detail=f"Custom constraint `{self._constraint_name}` {problem}."
        )

    def _build_operation(self, node: Operation) -> Cells:
        left, right = self.build_aligned(self.build(node.left), self.build(node.right))
        types = left.component_types if left.has_components else right.component_types
        match node.operator:
            case Operator.ADD:
                value = build_addition(left.value, right.value)
            case Operator.SUBTRACT:
                value = build_addition(left.value, -right.value)
            case Operator.MULTIPLY:
                value = self._build_product(left.value, right.value)
            case Operator.DIVIDE:
                value = self._build_quotient(left.value, right.value)
        return Cells(value, types)

    def _build_product(self, left: Value, right: Value) -> Value:
        """The check refuses a product of two variables."""
        if isinstance(right, xr.DataArray):
            return _build_scaled(left, right)
        if isinstance(left, xr.DataArray):
            return _build_scaled(right, left)
        raise self.build_error("does not resolve on PyPSA")

    def _build_quotient(self, dividend: Value, divisor: Value) -> Value:
        if not isinstance(divisor, xr.DataArray):
            raise self.build_error("does not resolve on PyPSA")
        zero = divisor == 0
        if bool(zero.any()):
            raise self.build_error(
                f"divides by an input that is zero{build_cell_description(zero)}"
            )
        return dividend / divisor

    def _build_call(self, node: Call) -> Cells:
        if node.function == "total_timestep_weight":
            return Cells(xr.DataArray(float(self._weights.sum())), {})
        argument = self.build(node.arguments[0])
        if node.window is not None:
            return Cells(self._build_windowed(node, argument.value), argument.component_types)
        dims = _COLLAPSED.get(node.over, ())
        types = {} if NAME in dims else argument.component_types
        value = argument.value
        match node.function:
            case "sum":
                return Cells(self._build_sum(value, dims), types)
            case "mean":
                count = self._build_count(value, dims)
                return Cells(self._build_sum(value, dims) / count.where(count != 0, 1.0), types)
            case "count":
                return Cells(self._build_count(value, dims), types)
            case "abs" if isinstance(value, xr.DataArray):
                return Cells(abs(value), types)
            case "min" | "max" if isinstance(value, xr.DataArray):
                return Cells(self._build_extreme(node.function, value, dims), types)
        raise self.build_error("does not resolve on PyPSA")

    def _build_windowed(self, node: Call, value: Value) -> Value:
        """One cell for each window, on the ``snapshot`` dimension at the window's first
        timestep, so that two windowed sides align and a row is stored at that timestep."""
        window = node.window
        if isinstance(value, xr.DataArray) and value.size == 0 and SNAPSHOT not in value.dims:
            # A selection that matches nothing has no timesteps to group, and counts as zero.
            value = value * xr.zeros_like(self._weights)
        if window is None or SNAPSHOT not in value.dims:
            raise self.build_error("does not resolve on PyPSA")
        match node.function:
            case "sum":
                return self._build_window_sum(window, _build_scaled(value, self._weights))
            case "mean":
                hours = self._build_window_sum(window, self._weights)
                assert isinstance(hours, xr.DataArray)
                weighted = self._build_window_sum(window, _build_scaled(value, self._weights))
                return weighted / hours.where(hours != 0, 1.0)
            case "count":
                ones = xr.ones_like(value if isinstance(value, xr.DataArray) else value.const)
                return self._build_window_sum(window, ones * self._weights)
            case "min" if isinstance(value, xr.DataArray):
                return self._build_at_firsts(window, self._build_split(window, value).min())
            case "max" if isinstance(value, xr.DataArray):
                return self._build_at_firsts(window, self._build_split(window, value).max())
        raise self.build_error("does not resolve on PyPSA")

    def _build_window_sum(self, window: Window, value: Value) -> Value:
        return self._build_at_firsts(window, self._build_split(window, value).sum())

    def _build_split(self, window: Window, value: Value) -> Any:
        if isinstance(window, Period):
            return value.groupby(self._build_period_firsts(window))
        return value.rolling({SNAPSHOT: window.size})

    def _build_at_firsts(self, window: Window, reduced: Value) -> Value:
        """A rolling window comes labelled by its last timestep. linopy keeps the partial
        windows at the start, where xarray gives NaN; the slice from ``size - 1`` drops
        both."""
        if isinstance(window, Period):
            positions = np.asarray(reduced.indexes[_PERIOD].to_numpy(), dtype=np.int64)
            return reduced.rename({_PERIOD: SNAPSHOT}).assign_coords(
                {SNAPSHOT: self._snapshots[positions]}
            )
        whole = reduced.isel({SNAPSHOT: slice(window.size - 1, None)})
        return whole.assign_coords({SNAPSHOT: self._snapshots[: whole.sizes[SNAPSHOT]]})

    def _build_period_firsts(self, period: Period) -> xr.DataArray:
        """For each snapshot, the position of the first snapshot of its period."""
        keys = build_period_keys([str(label) for label in self._snapshots], period)
        if isinstance(keys, UnreadableLabel):
            raise self.build_error("does not resolve on PyPSA")
        firsts: dict[int, int] = {}
        for position, key in enumerate(keys):
            firsts.setdefault(key, position)
        return xr.DataArray(
            [firsts[key] for key in keys],
            coords={SNAPSHOT: self._snapshots},
            dims=SNAPSHOT,
            name=_PERIOD,
        )

    def _build_sum(self, value: Value, dims: Sequence[str]) -> Value:
        """Over time weighted by each snapshot's weighting, as PyPSA weights energy."""
        if SNAPSHOT in dims and SNAPSHOT in value.dims:
            value = _build_scaled(value, self._weights)
        present = [dim for dim in dims if dim in value.dims]
        return value.sum(present) if present else value

    def _build_count(self, value: Value, dims: Sequence[str]) -> xr.DataArray:
        ones = xr.ones_like(value if isinstance(value, xr.DataArray) else value.const)
        counted = self._build_sum(ones, dims)
        assert isinstance(counted, xr.DataArray)
        return counted

    def _build_extreme(
        self, function: str, value: xr.DataArray, dims: Sequence[str]
    ) -> xr.DataArray:
        present = [dim for dim in dims if dim in value.dims]
        if any(value.sizes[dim] == 0 for dim in present):
            raise self.build_error(f"takes the {function} of no value")
        if not present:
            return value
        return value.min(present) if function == "min" else value.max(present)

    def _build_quantity(self, node: Quantity) -> Cells:
        names = self._list_names(node)
        if node.step is None:
            facts = self._get_facts(node.component_type, node.attribute)
            if facts.kind is AttributeKind.VARIABLE:
                value = self._read_variable(node.component_type, node.attribute, names)
            else:
                value = self._read_input(
                    node.component_type, node.attribute, names, names, facts.is_over_time
                )
        else:
            target = self._get_facts(node.component_type, node.step).references
            facts = self._get_facts(target or "", node.attribute)
            if target is None or facts.kind is not AttributeKind.INPUT:
                raise self.build_error("does not resolve on PyPSA")
            targets = self._read_references(node.component_type, node.step, names)
            value = self._read_input(target, node.attribute, targets, names, facts.is_over_time)
        cells = Cells(value, dict.fromkeys(names, node.component_type))
        if is_one_name(node.filters):
            return Cells(cells.value.sum(NAME), {})
        return cells

    def _get_facts(self, component_type: str, attribute: str) -> AttributeFacts:
        facts = self._lookup.find_attribute(component_type, attribute)
        if facts is None or facts.kind is AttributeKind.RESULT:
            raise self.build_error("does not resolve on PyPSA")
        return facts

    def _list_names(self, node: Quantity) -> list[str]:
        """In the order the network holds them, which is the order PyPSA's frames hold."""
        matches = set(self._lookup.list_matches(node))
        static = self._network.components[node.component_type].static
        return [str(name) for name in static.index if str(name) in matches]

    def _read_references(self, component_type: str, attribute: str, names: list[str]) -> list[str]:
        static = self._network.components[component_type].static
        return [str(held) for held in static.loc[names, attribute]]

    def _read_variable(self, component_type: str, attribute: str, names: list[str]) -> Value:
        """A capacity is a variable where the component is extendable and its fixed value
        where it is not; PyPSA makes no variable for the second."""
        variable_name = f"{component_type}-{_FLOWS.get((component_type, attribute), attribute)}"
        held = dict(self._network.model.variables.items()).get(variable_name)
        solved = [] if held is None else [name for name in names if name in held.indexes[NAME]]
        static = self._network.components[component_type].static
        fixed = xr.DataArray(
            [
                0.0
                if name in solved or attribute not in static.columns
                else float(static.at[name, attribute])
                for name in names
            ],
            coords={NAME: names},
            dims=NAME,
        )
        if held is None or not solved:
            return fixed
        expression = 1 * held.sel({NAME: solved})
        if (component_type, attribute) == ("Link", "p1"):
            efficiency = self._read_input(component_type, "efficiency", solved, solved, True)
            expression = expression * -efficiency
        elif attribute == "p1" and component_type in ("Line", "Transformer"):
            expression = -expression
        losses = dict(self._network.model.variables.items()).get(f"{component_type}-loss")
        if component_type == "Line" and attribute in ("p0", "p1") and losses is not None:
            # PyPSA writes half of a line's loss onto each end's reported flow, and
            # leaves a transformer's off both.
            expression = expression + 0.5 * losses.sel({NAME: solved})
        return build_addition(_build_reindexed(expression, names), fixed)

    def _read_input(
        self,
        component_type: str,
        attribute: str,
        targets: list[str],
        names: list[str],
        is_over_time: bool,
    ) -> xr.DataArray:
        """``attribute`` of each of ``targets``, labelled by ``names``: the components a
        step starts from, or the targets themselves."""
        try:
            if is_over_time:
                dense = self._network.get_switchable_as_dense(component_type, attribute)
                held = np.asarray(dense.loc[self._snapshots, targets].to_numpy(), dtype=np.float64)
            else:
                static = self._network.components[component_type].static
                held = np.asarray(static.loc[targets, attribute].to_numpy(), dtype=np.float64)
        except KeyError as missing:
            raise self.build_error("does not resolve on PyPSA") from missing
        except (TypeError, ValueError) as text:
            raise self.build_error(
                f"reads `{component_type}.{attribute}`, which is not a number"
            ) from text
        if not is_over_time:
            return xr.DataArray(held, coords={NAME: names}, dims=NAME)
        self._validate_held(component_type, attribute, targets, held)
        return xr.DataArray(
            held, coords={SNAPSHOT: self._snapshots, NAME: names}, dims=(SNAPSHOT, NAME)
        )

    def _validate_held(
        self, component_type: str, attribute: str, targets: list[str], held: np.ndarray
    ) -> None:
        """Raises where a component's input has no value at a timestep, as a held series
        holding NaN can, which would make its row NaN and the solver drop it."""
        missing = np.isnan(held)
        if not missing.any():
            return
        column = int(missing.any(axis=0).argmax())
        row = int(missing[:, column].argmax())
        raise self.build_error(
            f"cannot be held: {component_type} `{targets[column]}` has no {attribute} "
            f"at timestep `{self._snapshots[row]}`"
        )


def build_addition(left: Value, right: Value) -> Value:
    """linopy adds a number to an expression, never an expression to a number."""
    if isinstance(right, linopy.LinearExpression) and not isinstance(left, linopy.LinearExpression):
        return right + left
    return left + right


def _build_scaled(left: Value, right: xr.DataArray) -> Value:
    return left * right


def _build_selected(cells: Cells, names: list[str]) -> Cells:
    return Cells(
        cells.value.sel({NAME: names}), {name: cells.component_types[name] for name in names}
    )


def _build_reindexed(
    expression: linopy.LinearExpression, names: list[str]
) -> linopy.LinearExpression:
    """Every one of ``names``, those the expression lacks holding no term and nothing."""
    reindexed = expression.reindex({NAME: names})
    data = reindexed.data.assign(
        coeffs=reindexed.coeffs.fillna(0.0), const=reindexed.const.fillna(0.0)
    )
    return linopy.LinearExpression(data, expression.model)


def build_cell_description(cells: xr.DataArray) -> str:
    """Where the first true cell is, as `` for `name` at `snapshot` ``."""
    found = np.argwhere(np.asarray(cells.to_numpy()))
    if not len(found):
        return ""
    words = {NAME: "for", SNAPSHOT: "at"}
    return "".join(
        f" {words.get(str(dim), 'at')} `{cells.coords[dim].to_numpy()[index]}`"
        for dim, index in zip(cells.dims, found[0], strict=True)
        if dim in cells.coords
    )
