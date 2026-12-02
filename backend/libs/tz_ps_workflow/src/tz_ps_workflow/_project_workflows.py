from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, replace

from tz_ps_datawarehouse import WorkflowWarehouse
from tz_ps_models import (
    VersionId,
    WorkflowCopiedFrom,
    WorkflowKey,
    WorkflowRecord,
    WorkflowSave,
    WorkflowVersionInfo,
)

from tz_ps_conductor import Project
from tz_ps_conductor.dependencies import get_warehouse
from tz_ps_workflow._generator import build_stored_module_text
from tz_ps_workflow._graph import WorkflowGraph
from tz_ps_workflow._launch import build_required_steps
from tz_ps_workflow._module_names import validate_module_names
from tz_ps_workflow._module_parser import parse_generated_text
from tz_ps_workflow._names import validate_stored_workflow_name
from tz_ps_workflow._workflow import Workflow


@dataclass(frozen=True)
class StoredWorkflow:
    """One version of a stored workflow, with the builder that version's code reads back
    into. Change ``workflow`` and pass it to ``save`` with ``version.version_id`` as
    ``expected_version_id``."""

    key: WorkflowKey
    workflow: Workflow
    version: WorkflowVersionInfo
    version_count: int


@dataclass(frozen=True)
class ProjectWorkflows:
    """The workflows of one project. Build one with ``ProjectWorkflows.get(project)``."""

    project: str
    warehouse: WorkflowWarehouse

    @classmethod
    def get(cls, project: str) -> ProjectWorkflows:
        """Raises ProjectNotFoundError for a project that does not exist."""
        Project.get(project)
        return cls(project, get_warehouse().workflows)

    def add(self, workflow: Workflow, *, title: str, description: str = "") -> StoredWorkflow:
        """Store a workflow's first version. Raises WorkflowAlreadyExistsError if the name
        is taken."""
        graph = workflow._graph
        validate_stored_workflow_name(graph.name)
        record = self.warehouse.add(self._build_save(graph, title, description))
        return _build_stored(record, workflow.copy())

    def save(
        self,
        workflow: Workflow,
        *,
        title: str,
        expected_version_id: VersionId,
        description: str = "",
    ) -> StoredWorkflow:
        """Store a new version on top of ``expected_version_id``.

        The key is ``workflow``'s own name: one workflow has one name everywhere
        (#1438, decision 8), so a builder renamed since it was opened names a workflow
        that does not exist, and this raises WorkflowNotFoundError.

        Raises WorkflowChangedError when the workflow moved on, whose message tells the
        modeller to reload.
        """
        graph = workflow._graph
        record = self.warehouse.save(
            self._build_save(graph, title, description),
            expected_version_id=expected_version_id,
        )
        return _build_stored(record, workflow.copy())

    def open(self, name: str, *, version_id: VersionId = VersionId.LATEST) -> StoredWorkflow:
        """The stored workflow at ``version_id``, the current version by default.

        Raises the parser's error when the stored code no longer reads back, which a step
        package that is gone or changed can cause. ``read_code`` answers the text either
        way (#1438, decision 11).
        """
        key = self._build_key(name)
        record = self.warehouse.get(key, version_id=version_id)
        # The version the record was read at, not ``version_id``: a save between the two
        # calls would otherwise answer a builder the record does not describe.
        graph = parse_generated_text(
            self.warehouse.read_code(key, version_id=record.version.version_id)
        )
        # The name the record is stored under, not the one in the code: a rename writes no
        # version, so the code of the versions it took still holds the old name, and a save
        # of this builder would name the workflow that name instead.
        return _build_stored(record, Workflow._build_around(replace(graph, name=key.name)))

    def get_record(self, name: str, *, version_id: VersionId = VersionId.LATEST) -> WorkflowRecord:
        """The version facts alone, which read whether or not the code still parses."""
        return self.warehouse.get(self._build_key(name), version_id=version_id)

    def read_code(self, name: str, *, version_id: VersionId = VersionId.LATEST) -> str:
        """The stored module's text, which reads whether or not it still parses."""
        return self.warehouse.read_code(self._build_key(name), version_id=version_id)

    def list(self) -> Sequence[WorkflowRecord]:
        return self.warehouse.list(self.project)

    def list_versions(self, name: str) -> Sequence[WorkflowVersionInfo]:
        return self.warehouse.list_versions(self._build_key(name))

    def restore_version(
        self,
        name: str,
        version_id: VersionId,
        *,
        expected_version_id: VersionId,
        title: str | None = None,
    ) -> WorkflowRecord:
        """Store the code of ``version_id`` as a new version on top of the current one.

        Answers the version facts alone, and never parses the code. The write has already
        happened by then, so a step package that has gone since would otherwise raise for
        a version that is stored. ``open`` reads it back when the caller wants the builder.
        """
        return self.warehouse.restore_version(
            self._build_key(name),
            version_id,
            expected_version_id=expected_version_id,
            title=title,
        )

    def rename(self, name: str, *, to_name: str, expected_version_id: VersionId) -> WorkflowRecord:
        """Move ``name`` and its whole version history to ``to_name`` within the project.

        Answers the version facts alone, as ``restore_version`` does. The move writes no
        version, so the code of the versions it took still holds ``name``, and reading it
        back would answer a builder under the old name. The save that follows the move
        writes the code of ``to_name`` as a new version on top (#1438, decision 8).

        Raises WorkflowAlreadyExistsError when the project holds ``to_name``,
        WorkflowChangedError when the workflow moved on, as ``save`` does, and
        ReservedNameError for a name the generated module already holds.
        """
        key = self._build_key(name)
        moved = validate_stored_workflow_name(to_name)
        self._validate_the_new_name_is_free_in_the_module(key, moved, expected_version_id)
        return self.warehouse.rename(key, moved, expected_version_id=expected_version_id)

    def _validate_the_new_name_is_free_in_the_module(
        self, key: WorkflowKey, moved: str, expected_version_id: VersionId
    ) -> None:
        """A move writes no version, so the save that follows it is what would meet a name
        the module already holds, by which time the workflow has moved. The check runs here
        instead, on the version the caller read."""
        graph = parse_generated_text(self.warehouse.read_code(key, version_id=expected_version_id))
        validate_module_names(replace(graph, name=moved))

    def copy(
        self,
        name: str,
        *,
        to_name: str,
        version_id: VersionId = VersionId.LATEST,
        title: str | None = None,
    ) -> StoredWorkflow:
        """Store ``version_id`` of ``name`` as the first version of ``to_name``.

        The copy's code holds its own name, so its hash differs from the source's
        (#1438, decision 8). Its first version records ``copied_from``, and takes the
        source version's title and description where the caller gives none.
        """
        key = self._build_key(name)
        source = self.warehouse.get(key, version_id=version_id)
        graph = replace(
            parse_generated_text(
                self.warehouse.read_code(key, version_id=source.version.version_id)
            ),
            name=validate_stored_workflow_name(to_name),
        )
        record = self.warehouse.add(
            self._build_save(
                graph,
                source.version.title if title is None else title,
                source.version.description,
            ),
            copied_from=WorkflowCopiedFrom(
                project=self.project, workflow=name, version_id=source.version.version_id
            ),
        )
        return _build_stored(record, Workflow._build_around(graph))

    def _build_save(self, graph: WorkflowGraph, title: str, description: str) -> WorkflowSave:
        validate_module_names(graph)
        _validate_every_step_is_installed(graph)
        return WorkflowSave(
            key=self._build_key(graph.name),
            code=build_stored_module_text(graph),
            title=title,
            description=description,
        )

    def _build_key(self, name: str) -> WorkflowKey:
        return WorkflowKey(self.project, name)


def _validate_every_step_is_installed(graph: WorkflowGraph) -> None:
    """``open`` parses the stored text, and the parser refuses an import no entry point
    announces, so a version stored with such a step could never be read back."""
    build_required_steps(graph)


def _build_stored(record: WorkflowRecord, workflow: Workflow) -> StoredWorkflow:
    return StoredWorkflow(record.key, workflow, record.version, record.version_count)
