from typing import Any

import pandas as pd


def as_python_scalar(value: Any) -> Any:
    """Turn a numpy scalar type (e.g. np.float64, np.int64, np.bool_) to native
    Python scalars, since ComponentModel only accepts bool | int | float | str."""
    item = getattr(value, "item", None)
    return item() if callable(item) else value


def is_scalar_equal(left: Any, right: Any) -> bool:
    """NaN-aware scalar equality: both NaN -> equal, one NaN -> not equal, else
    compare through as_python_scalar."""
    left_absent, right_absent = pd.isna(left), pd.isna(right)
    if left_absent or right_absent:
        return bool(left_absent and right_absent)
    return bool(as_python_scalar(left) == as_python_scalar(right))
