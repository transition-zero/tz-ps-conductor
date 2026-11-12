from __future__ import annotations

import math
from collections.abc import Sequence

TOLERANCE = 1e-6


def confirm_values(described: str, found: Sequence[float], expected: Sequence[float]) -> None:
    """``described`` names what the values are, as "bus 'electricity' priced"."""
    if not _match(found, expected):
        raise AssertionError(f"expected {described} {list(expected)}, found {list(found)}")


def confirm_sums_to_total(described: str, values: Sequence[float], total: float) -> None:
    if not math.isclose(math.fsum(values), total, rel_tol=TOLERANCE, abs_tol=TOLERANCE):
        raise AssertionError(
            f"expected the {described} in each snapshot to add up to its total {total!r}, "
            f"found {list(values)}, which add up to {math.fsum(values)!r}"
        )


def confirm_share(
    supplied: Sequence[Sequence[float]],
    demanded: Sequence[Sequence[float]],
    weights: Sequence[float],
    share: float,
) -> None:
    """Each of ``supplied`` and ``demanded`` holds one output's value at each snapshot."""
    found = _calculate_share(supplied, demanded, weights)
    if not math.isclose(found, share, rel_tol=TOLERANCE, abs_tol=TOLERANCE):
        raise AssertionError(
            f"expected a share of {share!r} counted by {list(weights)}, found {found!r}"
        )


def confirm_not_share(
    supplied: Sequence[Sequence[float]],
    demanded: Sequence[Sequence[float]],
    weights: Sequence[float],
    share: float,
) -> None:
    found = _calculate_share(supplied, demanded, weights)
    if math.isclose(found, share, rel_tol=TOLERANCE, abs_tol=TOLERANCE):
        raise AssertionError(
            f"expected a share other than {share!r} counted by {list(weights)}, found {found!r}"
        )


def _calculate_share(
    supplied: Sequence[Sequence[float]],
    demanded: Sequence[Sequence[float]],
    weights: Sequence[float],
) -> float:
    demand = _weigh(demanded, weights)
    if math.isclose(demand, 0.0, abs_tol=TOLERANCE):
        raise AssertionError(
            f"expected a positive demand counted by {list(weights)}, found {demand!r}"
        )
    return _weigh(supplied, weights) / demand


def _weigh(outputs: Sequence[Sequence[float]], weights: Sequence[float]) -> float:
    return math.fsum(
        weight * value for output in outputs for weight, value in zip(weights, output, strict=True)
    )


def confirm_idle_snapshots(generator: str, output: Sequence[float], count: int) -> None:
    idle = sum(1 for value in output if math.isclose(value, 0.0, abs_tol=TOLERANCE))
    if idle != count:
        raise AssertionError(
            f"expected generator {generator!r} idle in {count} snapshots, found {idle}: "
            f"{list(output)}"
        )


def confirm_delay(
    link: str, taken: Sequence[float], delivered: Sequence[float], snapshots: int
) -> None:
    """``delivered`` is the link's output at its far end, which PyPSA reports as negative."""
    count = len(taken)
    if len(delivered) != count:
        raise AssertionError(
            f"expected link {link!r} to deliver {count} values, as it took, "
            f"found {len(delivered)}: {list(delivered)}"
        )
    arriving = [-delivered[(index + snapshots) % count] for index in range(count)]
    if not _match(arriving, taken):
        raise AssertionError(
            f"expected link {link!r} to deliver {list(taken)} {snapshots} snapshots later, "
            f"found it delivered {[-value for value in delivered]}"
        )


def _match(found: Sequence[float], expected: Sequence[float]) -> bool:
    return len(found) == len(expected) and all(
        math.isclose(left, right, rel_tol=TOLERANCE, abs_tol=TOLERANCE)
        for left, right in zip(found, expected, strict=True)
    )
