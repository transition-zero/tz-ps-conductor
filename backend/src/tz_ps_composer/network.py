"""The Network container model.

Hand-written, deliberately not generated (#27): PyPSA's ``networks.csv``
describes the container object itself — snapshot indexes, DataFrames,
derived accessors — not a row-based component, so a projection would be
meaningless. PyPSA mirrors this: its own ``Network`` class is hand-written
Python, and nothing in its codebase loads ``networks.csv``.

Scope (milestone 1): a name and a uniqueness-enforced collection of the
generated component models, with PyPSA-flavoured string-keyed
``add`` / ``remove`` / ``get`` ergonomics plus typed ``add_component`` /
``remove_component`` twins, for the PyPSA <-> Network conversion (#8). Deliberately
deferred: snapshots and the timeline (milestone 2), network-level
metadata and parameters (``srid``, ``crs``, ...), platform identity
(UUID — arrives with persistence, #7), and cross-reference validation —
a component may name a bus that does not exist here; referential
integrity is registry/server-side work.
"""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, model_validator
from tz_ps_pypsa.models import Component

_COMPONENT_ADAPTER: TypeAdapter[Component] = TypeAdapter(Component)


def _duplicate_error(component: Component) -> str:
    return f"duplicate component {component.name!r} of type {component.component_type!r}"


def _component_key(component: Component) -> tuple[str, str]:
    """The identity a Network enforces uniqueness on. One definition so the
    incremental-add guard and the bulk-load validator can never disagree."""
    return (component.component_type, component.name)


class Network(BaseModel):
    """A named collection of components, unique per (component_type, name)."""

    model_config = ConfigDict(extra="forbid", validate_assignment=True)

    name: str = Field(min_length=1)
    # A tuple, not a list, so the (component_type, name) invariant cannot be
    # bypassed by in-place mutation: ``n.components.append(dup)`` has no append
    # to call. Every mutation flows through the helpers below (which check
    # uniqueness) or through validated assignment (which re-runs the validator).
    components: tuple[Component, ...] = Field(default_factory=tuple)

    @model_validator(mode="after")
    def _components_unique(self) -> Network:
        """Guards bulk construction/load, where a whole tuple arrives at once
        (e.g. re-hydrated from storage). The incremental path is guarded
        separately, and atomically, by :meth:`add_component`."""
        seen: set[tuple[str, str]] = set()
        for component in self.components:
            key = _component_key(component)
            if key in seen:
                raise ValueError(_duplicate_error(component))
            seen.add(key)
        return self

    def add(self, component_type: str, name: str, **attributes: object) -> Component:
        """Create, validate and attach a component (PyPSA's ``n.add`` ergonomics).

        The payload is validated through the discriminated union, so an
        unknown type fails on ``component_type`` and a mistyped attribute
        fails with ``extra_forbidden`` — before anything is attached. The
        typed alternative is :meth:`add_component` with an
        already-constructed model.
        """
        if name == "" or name.strip() != name:
            if name.strip() == "":
                raise ValueError("name must be non-empty")
            raise ValueError(f"name {name!r} has leading/trailing whitespace")

        component = _COMPONENT_ADAPTER.validate_python(
            {"component_type": component_type, "name": name, **attributes}
        )
        return self.add_component(component)

    def add_component(self, component: Component) -> Component:
        """Attach an already-constructed component (the typed route).

        ``n.add_component(Generator(name="gen_1", bus="zone_1"))`` — every
        attribute statically checked, unlike the string-keyed :meth:`add`.

        The guard rejects a duplicate *before* the tuple is reassigned, so a
        rejected add leaves the Network unchanged. That atomicity is why the
        check lives here and not only in :meth:`_components_unique`: under
        ``validate_assignment`` the validator runs *after* the field is set,
        so on its own it would raise yet leave the duplicate in place.
        """
        if self.get(component.component_type, component.name) is not None:
            raise ValueError(_duplicate_error(component))

        self.components = (*self.components, component)
        return component

    def remove(self, component_type: str, name: str) -> Component:
        """Detach and return the component of that type and name.

        Raises ``ValueError`` when absent — symmetric with the duplicate
        check on add. No cross-reference cleanup: a removed bus may still
        be named by lines or generators here; referential integrity is
        registry/server-side work, as on add.
        """
        component = self.get(component_type, name)
        if component is None:
            raise ValueError(f"no component {name!r} of type {component_type!r}")
        self.components = tuple(c for c in self.components if c is not component)
        return component

    def remove_component(self, component: Component) -> Component:
        """Detach an attached component (the typed route)."""
        return self.remove(component.component_type, component.name)

    def get(self, component_type: str, name: str) -> Component | None:
        """The component of that type and name, or None.

        Linear scan — fine at current scale; an index is the known upgrade
        path if networks grow to thousands of components.
        """
        for component in self.components:
            if _component_key(component) == (component_type, name):
                return component
        return None

    def of_type(self, component_type: str) -> list[Component]:
        """All components of one type, in insertion order."""
        return [c for c in self.components if c.component_type == component_type]
