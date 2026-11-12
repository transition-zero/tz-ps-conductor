from __future__ import annotations

from collections.abc import Callable, Sequence


def for_each[T](
    pass_function: Callable[..., T],
    /,
    *,
    start: T,
    items: Sequence[object],
    id: str,
    **variables: object,
) -> T:
    """Calls ``pass_function`` once for each item of ``items``, in order, and gives each pass
    the output of the pass before it. The first pass reads ``start``, and the loop gives the
    output of the last pass. The loop has a row of its own in the run's statuses."""
    raise NotImplementedError(f"the loop {id!r} runs a list of items, which no engine runs yet")
