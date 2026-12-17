"""Hand-kept, because the registry states a field's allowed values only in its description."""

from typing import Final

ALLOWED_VALUES: Final[dict[tuple[str, str], tuple[str, ...]]] = {
    ("Generator", "control"): ("PQ", "PV", "Slack"),
    ("GlobalConstraint", "sense"): ("<=", ">=", "=="),
    ("LineType", "mounting"): ("ol", "cs"),
    ("StorageUnit", "control"): ("PQ", "PV", "Slack"),
    ("Transformer", "model"): ("t", "pi"),
}
