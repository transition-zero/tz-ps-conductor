from __future__ import annotations

from collections.abc import Callable


def for_each[T, I](
    pass_function: Callable[..., T],
    /,
    *,
    start: T,
    items: tuple[I, ...],
    id: str,
    **variables: object,
) -> T:
    raise NotImplementedError(
        f"the loop {id!r} cannot run, because this version of tz_ps_workflow does not run a loop "
        "over a list"
    )
