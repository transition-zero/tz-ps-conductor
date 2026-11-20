from __future__ import annotations

import math
import re
from collections.abc import Mapping, Sequence
from typing import Any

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


def confirm_groups(
    described: str,
    found: Mapping[tuple[str | None, ...], Sequence[float | None]],
    expected: Mapping[tuple[str, ...], Sequence[float]],
) -> None:
    """Each group holds its total alone, or its value at each snapshot. A key a component
    lacks is None in ``found``, as is a snapshot a group holds no value for."""
    if set(found) != set(expected) or not all(
        _match(found[group], values) for group, values in expected.items()
    ):
        raise AssertionError(
            f"expected the {described} {_format_groups(expected)}, found {_format_groups(found)}"
        )


def _format_groups(groups: Mapping[Any, Sequence[float | None]]) -> dict[str, Any]:
    return {
        ", ".join(str(key) for key in group): list(values)
        for group, values in sorted(groups.items(), key=lambda held: str(held[0]))
    }


def confirm_no_values_per_snapshot(
    described: str, found: Mapping[tuple[str | None, ...], Sequence[float | None] | None]
) -> None:
    held = {group: values for group, values in found.items() if values is not None}
    if not found or held:
        raise AssertionError(
            f"expected every group of the {described} to hold no value at each snapshot, "
            f"found {dict(found)}"
        )


def _match(found: Sequence[float | None], expected: Sequence[float]) -> bool:
    return len(found) == len(expected) and all(
        left is not None and math.isclose(left, right, rel_tol=TOLERANCE, abs_tol=TOLERANCE)
        for left, right in zip(found, expected, strict=True)
    )


_NODE_LABEL = re.compile(r"[\[,]nodes=([^,\]]+)")


def confirm_differ(described: str, first: Sequence[float], second: Sequence[float]) -> None:
    if _match(first, second):
        raise AssertionError(f"expected {described} to differ, found {list(first)} for both")


def confirm_node_labels(described: str, attributes: Sequence[str], nodes: frozenset[str]) -> None:
    """``attributes`` are the names of the outputs, as ``flow_out[carriers=power,nodes=a]``."""
    found = {match.group(1) for name in attributes for match in _NODE_LABEL.finditer(name)}
    if found != nodes:
        raise AssertionError(
            f"expected the outputs of {described} to name the nodes {sorted(nodes)}, found "
            f"{sorted(found)} in {sorted(attributes)}"
        )


def confirm_exceeds(described: str, values: Sequence[float], floor: float) -> None:
    if not any(value > floor for value in values):
        raise AssertionError(
            f"expected {described} above {floor!r} somewhere, found {list(values)}"
        )


def confirm_number(described: str, value: object) -> None:
    if isinstance(value, bool) or not isinstance(value, int | float) or not math.isfinite(value):
        raise AssertionError(f"expected {described} to be a finite number, found {value!r}")


def confirm_counts_kept(read: Mapping[str, int], saved: Mapping[str, int]) -> None:
    if dict(read) != dict(saved):
        raise AssertionError(
            f"expected the version the run saved to hold the components of the version it "
            f"read, {dict(read)}, found {dict(saved)}"
        )
