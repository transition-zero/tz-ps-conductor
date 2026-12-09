"""The ViewWarehouse contract: the views a network has saved, keyed by the
network and held as one ordered list.

The list belongs to the network and to none of its versions: a save writes no network
version and changes no result. A rename of the network or of its project carries the list,
a delete of either removes it, and each backend's network and project warehouses see to
both.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Protocol, TypeAlias

from tz_ps_models import NetworkKey, View

ViewsChange: TypeAlias = Callable[[Sequence[View]], Sequence[View]]
"""The network's views as they stand, to the list to store in their place. It may run
more than once for one save, so it must do nothing but answer or raise."""


@dataclass(frozen=True)
class ViewGuard:
    view_id: str
    revision: str


class ViewWarehouse(Protocol):
    def find(self, key: NetworkKey) -> Sequence[View] | None:
        """The views the network has saved, in tab order. None for a network that has
        saved none, and for one that does not exist. Must create and change no record."""
        ...

    def save(
        self,
        key: NetworkKey,
        change: ViewsChange,
        *,
        seed: Sequence[View],
        guard: ViewGuard | None = None,
    ) -> Sequence[View]:
        """Store what ``change`` answers for the network's views, answering the list
        as stored.

        A network that has saved none starts from ``seed``, so its first save stores the
        seed with the change applied. An implementer must make the read, the guard, the
        change and the write one step for the network, so that no other save lands between
        them. What ``change`` raises is raised here, and nothing is written.

        A view that ``change`` answers equal to the one held keeps its ``revision``,
        and any other takes a new one, so a save to one view leaves the guard of
        another valid.

        Raises NetworkNotFoundError, and ViewChangedError when the view ``guard``
        names is held at another revision. A view that is gone is ``change``'s to
        refuse.
        """
        ...


class AsyncViewWarehouse(Protocol):
    """Each method keeps the contract that ``ViewWarehouse`` documents for its
    namesake."""

    async def find(self, key: NetworkKey) -> Sequence[View] | None: ...

    async def save(
        self,
        key: NetworkKey,
        change: ViewsChange,
        *,
        seed: Sequence[View],
        guard: ViewGuard | None = None,
    ) -> Sequence[View]: ...
