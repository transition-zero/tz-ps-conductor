from __future__ import annotations

import re
from dataclasses import dataclass
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    import linopy
    import xarray as xr

# PyPSA's names for the dispatch limits of a fixed-capacity component, such as
# "Generator-fix-p-upper" on the variable "Generator-p".
_LIMIT_ROWS = re.compile(r"^(?P<component>[A-Za-z]+)-fix-(?P<attribute>.+)-(?P<side>lower|upper)$")


@dataclass(frozen=True)
class LimitsAsBounds:
    moved: int
    kept: int
    is_quadratic: bool

    @property
    def summary(self) -> str:
        if self.is_quadratic:
            return (
                "Left the limit rows as rows: the objective is quadratic, and HiGHS's "
                "quadratic solver can be much slower when they are bounds"
            )
        return f"Moved {self.moved:,} limit rows to variable bounds; kept {self.kept:,} as rows"


def update_limits_as_bounds(model: linopy.Model) -> LimitsAsBounds:
    """Must run after every other row is added: PyPSA's security-constrained solve builds
    its contingency rows from these limit rows, and skips them silently when they are gone.

    A row moves only when it holds one term, with a coefficient of 1, on the variable it is
    named for. A row whose bound would cross the variable's other bound stays a row,
    because linopy refuses the crossed bound and HiGHS must still report the model
    infeasible."""
    if model.is_quadratic:
        return LimitsAsBounds(moved=0, kept=0, is_quadratic=True)
    moved = kept = 0
    for found in [_LIMIT_ROWS.match(name) for name in model.constraints]:
        if found is None:
            continue
        name = found.string
        rows = model.constraints[name]
        active = rows.labels != -1
        if _update_bound(model, found, rows, active):
            moved += int(active.sum())
            model.remove_constraints(name)
        else:
            kept += int(active.sum())
    return LimitsAsBounds(moved=moved, kept=kept, is_quadratic=False)


def _update_bound(
    model: linopy.Model, found: re.Match[str], rows: linopy.Constraint, active: xr.DataArray
) -> bool:
    variable_name = f"{found['component']}-{found['attribute']}"
    if rows.lhs.nterm != 1 or variable_name not in model.variables:
        return False
    variable = model.variables[variable_name]
    terms = rows.lhs.vars.isel(_term=0)
    if not bool(((rows.lhs.coeffs.isel(_term=0) == 1) | ~active).all()):
        return False
    if not bool(((terms == variable.labels.reindex_like(terms)) | ~active).all()):
        return False
    bound = rows.rhs.where(active).reindex_like(variable.labels)
    # A NaN bound, a row PyPSA masked, compares False and keeps the variable's own bound.
    if found["side"] == "lower":
        lower, upper = variable.lower.where(~(bound > variable.lower), bound), variable.upper
    else:
        lower, upper = variable.lower, variable.upper.where(~(bound < variable.upper), bound)
    if bool(((lower > upper) & (variable.labels != -1)).any()):
        return False
    variable.update(lower=lower, upper=upper)
    return True
