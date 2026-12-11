"""Hand-kept, because the registry states a field's allowed values only in its description."""

from typing import Final

ALLOWED_VALUES: Final[dict[tuple[str, str], tuple[str, ...]]] = {
    ("GlobalConstraint", "sense"): ("<=", ">=", "=="),
}
