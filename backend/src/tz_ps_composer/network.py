"""The Network container model.

Provides the API for working with a generalised power system network.

A Network has a name and is associated with a framework.

If a framework, has been registered then it's ComponentFactory will be
used to build ComponentModel instances. If however the framework is
unregistered, then ComponentModels will be built without validation.

Solving the network is only possible if the framework is registered.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from tz_ps_dw_models import ComponentKey, ComponentModel, Framework, NetworkModel
from tz_ps_dw_models.component import MetadataValue
from tz_ps_runner import (
    JobHandle,
    Outcome,
    Solver,
    discover_solvers,
    get_solver,
    job_store,
    result_store,
    update_job_status,
)


class Network:
    _model: NetworkModel

    def __new__(cls, name: str, framework: Framework | str) -> Network:
        framework = framework.name if isinstance(framework, Framework) else framework
        new_self = super().__new__(cls)
        new_self._model = NetworkModel(name=name, framework=framework)
        return new_self

    def __eq__(self, other: object) -> bool:
        if isinstance(other, Network):
            return self._model == other._model
        else:
            return False

    @classmethod
    def load_model(cls, obj: Any) -> Network:
        """Load a Network model from the given object."""
        inner_model = NetworkModel.model_validate(obj)
        result = Network(name=inner_model.name, framework=inner_model.framework)
        result._model = inner_model
        return result

    def model_dump(self) -> dict[str, Any]:
        """Dump this Network model into a dictionary."""
        raw_dict = self._model.model_dump()
        raw_dict["components"] = [c.model_dump(exclude_none=True) for c in self._model.components]
        return raw_dict

    @property
    def name(self) -> str:
        """The name of the network."""
        return self._model.name

    @name.setter
    def name(self, name: str) -> None:
        self._model.name = name

    @property
    def framework(self) -> str:
        """The framework this network belongs to.
        Note: does not confirm that the framework has been initialized.
        """
        return self._model.framework

    def framework_is_registered(self) -> bool:
        """Whether the framework this network belongs to is registered."""
        try:
            Framework.get(self.framework)
            return True
        except KeyError:
            return False

    def _get_framework(self) -> Framework:
        try:
            return Framework.get(self.framework)
        except KeyError as key_error:
            raise KeyError(f"framework {self.framework!r} not registered") from key_error

    def _create_component(
        self, component_type: str, name: str, attributes: dict[str, object]
    ) -> ComponentModel:
        if self.framework_is_registered():
            component = self._get_framework().make_component(
                {"component_type": component_type, "name": name, **attributes}
            )
        else:
            non_none_attributes = {k: v for k, v in attributes.items() if v is not None}
            meta: dict[str, MetadataValue] = {
                k: v for k, v in attributes.items() if isinstance(v, MetadataValue)
            }

            if len(non_none_attributes) != len(meta):
                list_keys = ", ".join(k for k in non_none_attributes if k not in meta)
                raise ValueError("Invalid component attributes: " + list_keys)

            component = ComponentModel(component_type=component_type, name=name, metadata=meta)
        return component

    @property
    def components(self) -> tuple[ComponentModel, ...]:
        """The components of this network in insertion order."""
        return self._model.components

    @components.setter
    def components(self, components: list[ComponentModel]) -> None:
        """Set the components of this network.

        Will raise ``ValueError`` if there are duplicate components.
        """
        self._model.set_components(components)

    def get(self, component_type: str, name: str) -> ComponentModel | None:
        """The component of that type and name, or None."""
        return self._model.get(ComponentKey(component_type=component_type, name=name))

    def of_type(self, component_type: str) -> list[ComponentModel]:
        """All components of one type, in insertion order."""
        return self._model.of_type(component_type)

    def add(self, component_type: str, name: str, **attributes: object) -> ComponentModel:
        """Create, validate and attach a component.

        The payload is validated by the underlying frameworks.
        If the component is already in the network, raises ``ValueError``.
        """
        component = self._create_component(component_type, name, attributes)
        return self.add_component(component)

    def add_component(self, component: ComponentModel) -> ComponentModel:
        """Attach an already-constructed component.

        If the component is already in the network, raises ``ValueError``.
        """
        existing = self._model.get(
            ComponentKey(component_type=component.component_type, name=component.name)
        )
        if existing is not None:
            raise ValueError(
                f"duplicate component {component.name!r} of type {component.component_type!r}"
            )
        self._model.add_or_replace(component)
        return component

    def add_or_replace(
        self, component_type: str, name: str, **attributes: object
    ) -> ComponentModel | None:
        """Create, validate and attach a component, replacing any existing one.
        If the component is already in the network, returns the replaced component.
        Otherwise, returns None.
        """
        component = self._create_component(component_type, name, attributes)
        return self.add_or_replace_component(component)

    def add_or_replace_component(self, component: ComponentModel) -> ComponentModel | None:
        """Attach an already-constructed component, replacing any existing one.
        If the component is already in the network, returns the replaced component.
        Otherwise, returns None.
        """
        return self._model.add_or_replace(component)

    def remove(self, component_type: str, name: str) -> ComponentModel:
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

    def remove_if_present(self, component_type: str, name: str) -> ComponentModel | None:
        """Detach and return the component of that type and name.

        Note: No cross-reference cleanup: a removed bus may still
        be named by lines or generators here; referential integrity is
        registry/server-side work, as on add.
        """
        return self._model.remove_if_present(ComponentKey(component_type=component_type, name=name))

    def remove_component(self, component: ComponentModel) -> ComponentModel:
        """Detach an attached component (the typed route)."""
        return self.remove(component.component_type, component.name)

    def remove_component_if_present(self, component: ComponentModel) -> ComponentModel | None:
        """Detach an attached component if present, or return None (the typed route)."""
        return self.remove_if_present(component.component_type, component.name)

    def solve(
        self,
        *,
        params: Mapping[str, object] | None = None,
        solver: Solver | None = None,
    ) -> JobHandle:
        """Submit this network to its framework's solver. Fire-and-forget.

        Returns a ``JobHandle`` immediately; the result is read back through the
        handle by id, never returned here. In v1 the local solver runs inline
        so the handle is already terminal on return, but the contract is the
        same one an hours-long remote solve will use.

        Job state lives in the ambient stores (see ``tz_ps_runner.configure``);
        the solver reports completion out-of-band through the ambient
        ``update_job_status`` handler, so nothing about completion is threaded
        through here. The solver defaults to whatever plugin is installed for
        this network's framework (an installed solver package self-registers via
        entry-point discovery); ``solver`` may be injected for tests.

        Raises ``ValueError`` if the framework is not registered. If the solver
        cannot accept the work (``submit`` raises), the job is recorded as failed
        and the error is re-raised — distinct from a job that runs and fails,
        which surfaces as a failed handle.
        """
        if not self.framework_is_registered():
            raise ValueError(f"the framework '{self.framework}' is not registered")

        if solver is None:
            # Let installed solver packages self-register, then resolve.
            discover_solvers()
            solver = get_solver(self.framework)
        jobs = job_store()

        job_id = jobs.create()

        try:
            solver.submit(job_id, self._model, params or {})
        except Exception:
            # Dispatch failure: the job never ran. Record it (idempotent, so a
            # solver that completed before raising is untouched) and re-raise.
            update_job_status(job_id, Outcome.failure("dispatch_error"))
            raise

        return JobHandle(job_id=job_id, jobs=jobs, results=result_store())
