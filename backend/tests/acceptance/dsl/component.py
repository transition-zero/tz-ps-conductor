from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from tests.acceptance.dsl.root import Dsl


class ComponentDsl:
    """``component_type`` is the modeller's word for the type, such as ``bus`` or
    ``generator``."""

    def __init__(self, root: Dsl) -> None:
        self._root = root

    def has_component(
        self,
        component_type: str,
        name: str,
        bus: str | None = None,
        carrier: str | None = None,
    ) -> None:
        raise NotImplementedError

    def has_shape(self, name: str, component_type: str, component: str) -> None:
        raise NotImplementedError

    def rename(self, component_type: str, name: str, new_name: str) -> None:
        raise NotImplementedError

    def rename_to_slashed_name(self, component_type: str, name: str) -> None:
        raise NotImplementedError

    def confirm_present(self, component_type: str, name: str) -> None:
        raise NotImplementedError

    def confirm_present_under_slashed_name(self, component_type: str) -> None:
        raise NotImplementedError

    def confirm_absent(self, component_type: str, name: str) -> None:
        raise NotImplementedError

    def confirm_connected(
        self, component_type: str, name: str, bus: str, port: str | None = None
    ) -> None:
        raise NotImplementedError

    def confirm_carrier(self, component_type: str, name: str, carrier: str) -> None:
        raise NotImplementedError

    def confirm_shape_drawn_for(self, name: str, component_type: str, component: str) -> None:
        raise NotImplementedError

    def confirm_no_warnings(self) -> None:
        raise NotImplementedError

    def confirm_new_version(self) -> None:
        raise NotImplementedError

    def confirm_no_new_version(self) -> None:
        raise NotImplementedError

    def confirm_refused(self, reason: str) -> None:
        """``reason`` is the modeller's words, such as ``the name is taken``."""
        raise NotImplementedError
