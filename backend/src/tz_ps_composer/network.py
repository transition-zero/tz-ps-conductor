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

from collections import Counter

from pydantic import Field, PrivateAttr, TypeAdapter, computed_field, model_validator
from tz_ps_dw_models import NamedModel
from tz_ps_pypsa.models import Component

_COMPONENT_ADAPTER: TypeAdapter[Component] = TypeAdapter(Component)


def _duplicate_error(component: Component) -> ValueError:
    return ValueError(
        f"duplicate component {component.name!r} of type {component.component_type!r}"
    )


def _component_key(component: Component) -> tuple[str, str]:
    """The identity a Network enforces uniqueness on. One definition so the
    incremental-add guard and the bulk-load validator can never disagree."""
    return (component.component_type, component.name)


class Network(NamedModel):
    """A named collection of components, unique per (component_type, name)."""

    def __eq__(self, other: object) -> bool:
        if isinstance(other, Network):
            if self.name != other.name:
                return False
            if len(self._components) != len(other._components):
                return False
            for k, v in self._components.items():
                if k not in other._components or v != other._components[k]:
                    return False
            return True
        return False

    _components: dict[tuple[str, str], Component] = PrivateAttr(default_factory=dict)

    # Input-only: maps the "components" key from kwargs/JSON to this field.
    # excluded from serialisation — computed_field owns that side.
    components_input: list[Component] = Field(
        default_factory=list, validation_alias="components", exclude=True, repr=False
    )

    @model_validator(mode="after")
    def _init_components(self) -> Network:
        new_components: dict[tuple[str, str], Component] = {
            _component_key(c): c for c in self.components_input
        }
        if len(new_components) != len(self.components_input):
            ordered_keys = sorted([_component_key(c) for c in self.components_input])
            duplicates = [
                new_components[item] for item, count in Counter(ordered_keys).items() if count > 1
            ]
            if len(duplicates) == 1:
                raise _duplicate_error(duplicates[0])
            else:
                duplicates_str = ", ".join([f"{c.name} ({c.component_type})" for c in duplicates])
                raise ValueError("Multiple duplicate components found: " + duplicates_str)

        self._components = new_components
        return self

    @computed_field  # type: ignore
    @property
    def components(self) -> list[Component]:
        """
        Returns a list of this network's components.
        """
        return [*self._components.values()]

    def add_or_replace(self, component: Component) -> Component | None:
        """Add or replace an existing component.

        If there was an existing component, it will be replaced with the
        new one. The old component (or None) will be returned."""
        key = _component_key(component)
        result = self._components.get(key)
        self._components[key] = component
        return result

    def add(self, component_type: str, name: str, **attributes: object) -> Component:
        """Create, validate and attach a component (PyPSA's ``n.add`` ergonomics).

        The payload is validated through the discriminated union, so an
        unknown type fails on ``component_type`` and a mistyped attribute
        fails with ``extra_forbidden`` — before anything is attached. The
        typed alternative is :meth:`add_component` with an
        already-constructed model.
        """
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
        key = _component_key(component)
        if key in self._components:
            raise _duplicate_error(component)

        self._components[key] = component
        return component

    def remove_if_present(self, component_type: str, name: str) -> Component | None:
        """Remove an attached component from the network if present.

        Returns None if the component is not present otherwise returns
        the removed component.
        """
        key = (component_type, name)
        return self._components.pop(key, None)

    def remove(self, component_type: str, name: str) -> Component:
        """Detach and return the component of that type and name.

        Raises ``ValueError`` when absent — symmetric with the duplicate
        check on add. No cross-reference cleanup: a removed bus may still
        be named by lines or generators here; referential integrity is
        registry/server-side work, as on add.
        """
        result = self.remove_if_present(component_type, name)
        if result is None:
            raise ValueError(f"no component {name!r} of type {component_type!r}")
        return result

    def remove_component(self, component: Component) -> Component:
        """Detach an attached component (the typed route)."""
        return self.remove(component.component_type, component.name)

    def get(self, component_type: str, name: str) -> Component | None:
        """The component of that type and name, or None.

        Linear scan — fine at current scale; an index is the known upgrade
        path if networks grow to thousands of components.
        """
        return self._components.get((component_type, name), None)

    def of_type(self, component_type: str) -> list[Component]:
        """All components of one type, in insertion order."""
        return [c for c in self._components.values() if c.component_type == component_type]
