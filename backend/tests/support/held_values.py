from __future__ import annotations

import numpy as np


def normalise_held_value(value: object) -> object:
    """An array becomes a tuple of floats, so that it compares with ``==`` to a tuple
    written in a step."""
    if isinstance(value, np.ndarray):
        return tuple(value.tolist())
    return value
