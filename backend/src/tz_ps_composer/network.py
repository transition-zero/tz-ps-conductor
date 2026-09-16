"""Components are validated by the framework when one is registered; when it is not,
they are built without validation. Solving needs a solver registered for the framework,
a separate registry; solve() reports its absence as a failed job rather than raising.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import TYPE_CHECKING, Any, overload

from pydantic import JsonValue, ValidationError
from tz_ps_datawarehouse import Warehouse
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    ComponentModelType,
    ComponentType,
    Framework,
    NetworkModel,
    NetworkRef,
    NetworkStatus,
    Parameter,
    VersionId,
    VersionInfo,
    get_series_fields,
)
from tz_ps_runner import Runner, SolveRun

from tz_ps_composer.dependencies import (
    get_file_loader,
    get_runner,
    get_warehouse,
)
from tz_ps_composer.errors import (
    AttributeFailure,
    ComponentNotFoundError,
    DuplicateComponentError,
    InvalidComponentAttributesError,
    NetworkNotSolvedError,
)

if TYPE_CHECKING:
    from tz_ps_composer.project import Project


def _attribute_in(location: tuple[int | str, ...], component_type: str) -> str:
    """The attribute pydantic reports, less the union tag it routed through: a
    discriminated union puts the concrete class name in front of the field."""
    parts = [str(part) for part in location if not isinstance(part, int)]
    if parts[:1] == [component_type]:
        parts = parts[1:]
    return ".".join(parts)


def _results_of_the_held_version(
    project: Project, name: str, info: VersionInfo | None, status: NetworkStatus
) -> Network:
    """The unscoped half of ``Network.get_results``, module-level so the method it
    backs stays a dispatch rather than growing its own branching."""
    if info is None:
        raise NetworkNotSolvedError(
            project.name,
            name,
            "unsaved",
            remedy="This network has never been saved, so nothing has solved it.",
        )
    if info.authoring_run_id is not None and info.status is status:
        # Held version is itself what a solve wrote. Reloaded rather than returned
        # as self, so every get_results answers a fresh object.
        return project.load_network(name, version_id=info.version_id)
    return project.get_results(name, status=status, parent_version_id=info.version_id)


UNFILED_PROJECT = "unfiled"
"""Where a solve files a network that names no project of its own."""


class Network:
    _model: NetworkModel

    _version_info: VersionInfo | None
    """The version this object was loaded from or last saved as, or None for one built
    in memory. The whole VersionInfo, so a caller needing the authoring run or the
    status does not follow a read with a history lookup."""

    # The model as `_version_info` holds it, so a solve can tell an edited network from
    # an untouched one without reading the version back.
    _saved_document: str

    # None for a network built in memory, which falls back to the shared warehouse.
    _warehouse: Warehouse | None

    def __new__(cls, name: str, framework: Framework | str) -> Network:
        framework = framework if isinstance(framework, str) else framework.name
        new_self = super().__new__(cls)
        new_self._model = NetworkModel(name=name, framework_name=framework)
        new_self._version_info = None
        new_self._saved_document = ""
        new_self._warehouse = None
        return new_self

    def __eq__(self, other: object) -> bool:
        if isinstance(other, Network):
            return self._model == other._model
        else:
            return False

    @classmethod
    def import_network(cls, framework: Framework | str, network: Any) -> Network:
        """Import a Network model via a framework."""
        framework = Framework.get(framework) if isinstance(framework, str) else framework
        inner_model = framework.import_network(network)
        result = Network(name=inner_model.name, framework=inner_model.framework_name)
        result._model = inner_model
        return result

    @classmethod
    def import_file(cls, framework: Framework | str, path: Path | str) -> Network:
        """Read a network file into an unsaved Network. Nothing is persisted.

        The framework is passed on as given, so a caller's own instance does the
        import. Its name is used only to find the reader, because that is resolved by
        entry point rather than from the object.
        """
        name = framework if isinstance(framework, str) else framework.name
        return cls.import_network(framework, get_file_loader(name)(path))

    @classmethod
    def load_model(cls, obj: Any) -> Network:
        """Load a Network model from the given object."""
        inner_model = NetworkModel.model_validate(obj)
        result = Network(name=inner_model.name, framework=inner_model.framework_name)
        result._model = inner_model
        return result

    def model_dump(self) -> dict[str, Any]:
        """Dump this Network model into a dictionary."""
        return self._model.model_dump()

    def save(self, *, title: str, description: str = "") -> VersionInfo:
        """Save this network via its project.

        A network never persisted (version is None) is created; one already
        persisted is updated at its currently-held version. Raises
        ProjectNotFoundError if self.project doesn't name an existing,
        created project. A network is validated before it is stored, so a
        parameter whose kind contradicts the framework raises ValueKindError and
        a wrong value count raises ValueCountError.
        """
        self._model.validate_values()
        project = self.project
        return project.save_network(self, title=title, description=description)

    def list_versions(
        self,
        *,
        solved: bool | None = None,
        status: NetworkStatus | None = None,
        run_id: str | None = None,
        parent_version_id: VersionId | None = None,
    ) -> list[VersionInfo]:
        """This network's versions, oldest first. Not scoped to the version held: a
        history has no version to scope to."""
        return self.project.list_versions(
            self.name,
            solved=solved,
            status=status,
            run_id=run_id,
            parent_version_id=parent_version_id,
        )

    def get_results(
        self,
        *,
        version_id: VersionId | None = None,
        status: NetworkStatus = NetworkStatus.SUCCEEDED,
        run_id: str | None = None,
        parent_version_id: VersionId | None = None,
    ) -> Network:
        """The results for the version this network holds: the solve that ran against
        it, or this version itself when that is what a solve wrote.

        Naming any selector asks the project instead, unscoped.

        **This cannot answer on a NON_VERSIONED backend.** That adapter keeps one
        version and no genealogy: the version it reports names no parent and carries no
        authoring run, so neither half of the scoped question can match and this raises
        NetworkNotSolvedError however the solve went. Results are read by name there,
        with ``Project.get_results(name)``, which narrows on status alone.
        """
        if version_id is None and run_id is None and parent_version_id is None:
            return _results_of_the_held_version(self.project, self.name, self._version_info, status)
        return self.project.get_results(
            self.name,
            version_id=version_id,
            status=status,
            run_id=run_id,
            parent_version_id=parent_version_id,
        )

    def has_results(
        self,
        *,
        version_id: VersionId | None = None,
        status: NetworkStatus = NetworkStatus.SUCCEEDED,
        run_id: str | None = None,
        parent_version_id: VersionId | None = None,
    ) -> bool:
        """Whether ``get_results`` would answer, and so False on a NON_VERSIONED
        backend even straight after a solve, for the reason ``get_results`` gives.

        Never raises for a network or version that is absent; still raises ValueError
        for a contradictory selection, the same programming error ``get_results``
        refuses, and still raises ProjectNotFoundError for a network naming no created
        project, as every call through ``self.project`` does.

        Answered from version metadata alone, never by reading a model: a caller
        reporting status must not pay for the network's numbers, which is why
        ``Project.has_results`` goes through summaries rather than ``get_results`` too.
        """
        project = self.project
        if version_id is not None or run_id is not None or parent_version_id is not None:
            return project.has_results(
                self.name,
                version_id=version_id,
                status=status,
                run_id=run_id,
                parent_version_id=parent_version_id,
            )
        info = self._version_info
        if info is None:
            return False
        if info.authoring_run_id is not None and info.status is status:
            return True
        return project.has_results(self.name, status=status, parent_version_id=info.version_id)

    def get_latest(self) -> Network:
        """This network at its current version, as a new object.

        A rebind rather than a reload: unsaved edits on the object in hand are not
        silently dropped by a read.
        """
        return self.project.load_network(self.name)

    @property
    def version(self) -> VersionId | None:
        """The current version id of this network."""
        return None if self._version_info is None else self._version_info.version_id

    @property
    def version_info(self) -> VersionInfo | None:
        """The version this network was read at, with its authoring run and status."""
        return self._version_info

    @property
    def model(self) -> NetworkModel:
        return self._model

    def _record_saved_version(self, info: VersionInfo) -> None:
        self._version_info = info
        self._saved_document = self._model.model_dump_json()

    def _bind_warehouse(self, warehouse: Warehouse) -> None:
        self._warehouse = warehouse

    @property
    def project_name(self) -> str:
        """The project this network belongs to (empty string if not yet assigned)."""
        return self._model.project_name

    @project_name.setter
    def project_name(self, project: str) -> None:
        self._model.project_name = project

    @property
    def project(self) -> Project:
        """The project this network belongs to."""
        from tz_ps_composer.project import Project  # local import: project.py

        # imports Network at module level, so importing Project here (rather
        # than at the top of this file) avoids a circular import.
        return Project.using(self._warehouse or get_warehouse()).get(self.project_name)

    @project.setter
    def project(self, project: Project) -> None:
        self._model.project_name = project.name

    @property
    def name(self) -> str:
        """The name of the network."""
        return self._model.name

    @name.setter
    def name(self, name: str) -> None:
        self._model.name = name

    @property
    def framework_name(self) -> str:
        """The framework this network belongs to.
        Note: does not confirm that the framework has been initialized.
        """
        return self._model.framework_name

    @framework_name.setter
    def framework_name(self, framework_name: str) -> None:
        """Set the framework name."""
        self._model.framework_name = framework_name

    @property
    def framework(self) -> Framework:
        """The framework this network belongs to."""
        return self._model.framework

    @framework.setter
    def framework(self, framework: Framework) -> None:
        """Set the framework via a Framework model."""
        self._model.framework = framework

    def framework_is_registered(self) -> bool:
        return Framework.is_registered(self.framework_name)

    def _create_component(
        self, component_type: str, name: str, attributes: dict[str, object]
    ) -> ComponentModel:
        # Before the build, not after it: a type the framework does not declare is its
        # own error, and left to the build it arrives as a union-tag failure instead.
        self._validate_component_type(component_type)
        if self.framework_is_registered():
            component = self._validated_component(component_type, name, attributes)
        else:
            non_none_attributes = {k: v for k, v in attributes.items() if v is not None}
            # dict[str, Any] rather than the scalar union: mypy matches **kwargs
            # against every field, and `unmapped` is an invariant dict.
            meta: dict[str, Any] = {
                k: v for k, v in attributes.items() if ComponentModel.is_metadata_value(v)
            }

            if len(non_none_attributes) != len(meta):
                list_keys = ", ".join(k for k in non_none_attributes if k not in meta)
                raise InvalidComponentAttributesError("Invalid component attributes: " + list_keys)

            component = ComponentModel(component_type=component_type, name=name, **meta)
        return component

    def _validated_component(
        self, component_type: str, name: str, attributes: dict[str, object]
    ) -> ComponentModel:
        """A framework validates with pydantic, whose ValidationError says nothing a
        transport can map, so it is translated here rather than left to escape."""
        try:
            return self.framework.build_component(
                {"component_type": component_type, "name": name, **attributes}
            )
        except ValidationError as exc:
            failures = tuple(
                AttributeFailure(_attribute_in(error["loc"], component_type), error["msg"])
                for error in exc.errors()
            )
            raise InvalidComponentAttributesError(
                f"invalid attributes for {component_type} {name!r}: "
                + ", ".join(f"{each.attribute} - {each.message}" for each in failures),
                failures,
            ) from exc

    def _validate_component_type(self, component_type: str) -> None:
        self._model.validate_component_type(component_type)

    @property
    def components(self) -> tuple[ComponentModel, ...]:
        return self._model.components

    @components.setter
    def components(self, components: list[ComponentModel]) -> None:
        """Set the components of this network.

        Will raise ``ValueError`` if there are duplicate components.
        """
        self._model.set_components(components)

    @overload
    def get(self, component_type: str, name: str) -> ComponentModel | None: ...

    @overload
    def get(
        self, component_type: type[ComponentModelType], name: str
    ) -> ComponentModelType | None: ...

    def get(self, component_type: str | type[ComponentModel], name: str) -> ComponentModel | None:
        """The component of that type and name, or None."""
        if isinstance(component_type, type):
            return self._model.find_component_of_class(component_type, name)
        return self._model.find_component(ComponentKey(component_type=component_type, name=name))

    @overload
    def of_type(self, component_type: str | ComponentType) -> list[ComponentModel]: ...

    @overload
    def of_type(self, component_type: type[ComponentModelType]) -> list[ComponentModelType]: ...

    def of_type(self, component_type: str | ComponentType | type[ComponentModel]) -> list[Any]:
        """All components of one type, in insertion order."""
        return self._model.list_components_of_type(component_type)

    def set_parameter(self, component: ComponentModel, parameter: Parameter) -> None:
        """Attach a parameter to a component of this network.

        Whether the attribute may hold a series is resolved here rather than by
        the caller: a component cannot reach its framework, and a framework that
        declares capability from a registry rather than from generated classes is
        invisible to it.
        """
        key = ComponentKey(component_type=component.component_type, name=component.name)
        if self._model.find_component(key) is not component:
            raise ComponentNotFoundError(
                f"{component.name!r} of type {component.component_type!r} is not in "
                f"{self.name!r}, so the parameter would attach to nothing this network holds."
            )
        component.set_parameter(
            parameter, capable=get_series_fields(component, self.framework_name)
        )
        # A component is edited in place here, so the model cannot see the edit.
        self._model.clear_results()

    def add(self, component_type: str, name: str, **attributes: object) -> ComponentModel:
        """Create, validate and attach a component.

        The payload is validated by the underlying frameworks.
        If the component is already in the network, raises ``ValueError``.
        """
        component = self._create_component(component_type, name, attributes)
        return self.add_component(component)

    def add_component(self, component: ComponentModelType) -> ComponentModelType:
        """Attach an already-constructed component.

        Raises ValueError if component_type isn't declared by this network's
        framework, or if the component is already in the network.
        """
        self._validate_component_type(component.component_type)
        existing = self._model.find_component(
            ComponentKey(component_type=component.component_type, name=component.name)
        )
        if existing is not None:
            raise DuplicateComponentError(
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

        Raises ValueError if component_type isn't declared by this network's
        framework. If the component is already in the network, returns the
        replaced component. Otherwise, returns None.
        """
        self._validate_component_type(component.component_type)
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
            raise ComponentNotFoundError(f"no component {name!r} of type {component_type!r}")
        return result

    def remove_if_present(self, component_type: str, name: str) -> ComponentModel | None:
        """Detach and return the component of that type and name.

        Note: No cross-reference cleanup: a removed bus may still
        be named by lines or generators here; referential integrity is
        registry/server-side work, as on add.
        """
        return self._model.remove_if_present(ComponentKey(component_type=component_type, name=name))

    def remove_component(self, component: ComponentModelType) -> ComponentModelType:
        """Detach an attached component (the typed route).

        Raises ComponentNotFoundError if the component isn't present, which
        includes one under the same key stored as a different class. An absent
        component whose component_type isn't declared by this network's framework
        raises ValueError instead, from the type check.
        """
        result = self.remove_component_if_present(component)
        if result is None:
            raise ComponentNotFoundError(
                f"no component {component.name!r} of type {component.component_type!r}"
            )
        return result

    def remove_component_if_present(
        self, component: ComponentModelType
    ) -> ComponentModelType | None:
        """Detach an attached component if present, or return None (the typed route).

        Present means the same key holds an instance of the component's own
        class, matching what ``get`` and ``of_type`` report; one stored as a
        different class is absent here too. A component already attached (e.g.
        via the ``components`` setter, which bypasses type validation) is
        removable regardless of whether its type is declared. Only when the
        component isn't found does an undeclared type raise, to distinguish
        "invalid type" from a legitimate "not found".
        """
        key = ComponentKey(component_type=component.component_type, name=component.name)
        stored = self._model.find_component(key)
        if stored is None or not isinstance(stored, type(component)):
            self._validate_component_type(component.component_type)
            return None
        self._model.remove_if_present(key)
        return stored

    # -- timesteps -----------------------------------------------------------

    @property
    def timesteps(self) -> tuple[str, ...]:
        """The ordered timesteps of this network."""
        return self._model.timesteps

    @timesteps.setter
    def timesteps(self, timesteps: Sequence[object]) -> None:
        """Set the network's ordered timesteps.

        Labels are canonicalised by type (datetime-like via ``isoformat``, others
        via ``str``), source order is preserved, and they must be unique after
        canonicalisation. This is the entry point for adding a time index to a
        network built manually; the PyPSA importer sets them from the network's
        snapshots.
        """
        self._model.timesteps = timesteps  # type: ignore[assignment]

    def solve(
        self,
        *,
        params: Mapping[str, JsonValue] | None = None,
        runner: Runner | None = None,
        idempotency_key: str | None = None,
    ) -> SolveRun:
        """Trigger a solve and return a SolveRun without waiting; awaiting the run
        suspends until the completion callback records a terminal outcome. Every solve
        failure (no solver, unprovisioned runtime, infeasible model) arrives as a failed
        outcome on the run rather than an exception — awaited or not. Omit ``runner`` to
        use the shared one. ``params`` is stored with the run, so it holds only what
        JSON can. ``idempotency_key`` makes a retried submission return the first run
        instead of solving again; unlike a solve failure it does raise,
        IdempotencyConflictError, when the key was used for another request. It also
        validates the network before anything is submitted, so a parameter whose
        kind contradicts the framework raises ValueKindError and a wrong value
        count raises ValueCountError."""
        self._model.validate_values()
        if self.version is None or self._model.model_dump_json() != self._saved_document:
            self._store_before_solving()
        resolved = runner or get_runner()
        run_id = resolved.solve(self._network_ref(), params or {}, idempotency_key=idempotency_key)
        return SolveRun(run_id, resolved)

    def _store_before_solving(self) -> None:
        """A run's ``NetworkRef`` is the parent of the version its results become, so it
        has to name a version holding what was actually solved — which a network edited
        since its last save does not have, any more than one never saved at all.

        A solve that changed nothing must store nothing, or a replayed
        ``idempotency_key`` would meet a second version and read as another request.
        """
        from tz_ps_composer.project import Project

        warehouse = self._warehouse or get_warehouse()
        name = self.project_name or UNFILED_PROJECT
        projects = Project.using(warehouse)
        project = projects.get(name) if warehouse.projects.exists(name) else projects.create(name)
        project.file_network(self, title="save before solving")

    def _network_ref(self) -> NetworkRef:
        """``_store_before_solving`` runs first, so a solve always has a version to
        name."""
        version = self.version
        assert version is not None
        return NetworkRef(project=self.project_name, name=self.name, version_id=version)
