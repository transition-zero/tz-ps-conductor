"""The Python calls for a workflow stored in a project.

A notebook and an HTTP route call these same methods, which is what #817 asks for: the
HTTP API translates each request into calls to the fluent API. The warehouse keeps the
version records and the object store keeps the code, so a run and a version of the same
workflow share one code object.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace

from pydantic import JsonValue
from tz_ps_datawarehouse import ReservedProjectError, WorkflowWarehouse
from tz_ps_models import (
    VersionId,
    WorkflowCopiedFrom,
    WorkflowKey,
    WorkflowRecord,
    WorkflowSave,
    WorkflowVersionInfo,
)
from tz_ps_ports import ObjectStore

from tz_ps_conductor import Project
from tz_ps_conductor.dependencies import get_object_store, get_warehouse
from tz_ps_workflow._generator import build_module_text
from tz_ps_workflow._graph import WorkflowGraph
from tz_ps_workflow._launch import (
    RunArguments,
    RunFromArguments,
    run_workflow,
    run_workflow_from,
)
from tz_ps_workflow._module_parser import parse_generated_text
from tz_ps_workflow._names import build_python_name, validate_workflow_name
from tz_ps_workflow._run import WorkflowRun
from tz_ps_workflow._stored_code import read_module_text, write_module_text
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
    # ``workflow`` is the builder a modeller edits before a save, so ``run`` reads this
    # snapshot instead: a run records ``version.version_id`` and must run that version.
    _version_graph: WorkflowGraph

    def run(
        self,
        *,
        solve_params: Mapping[str, Mapping[str, JsonValue]] | None = None,
        idempotency_key: str | None = None,
        up_to: str | None = None,
        **values: object,
    ) -> WorkflowRun:
        """Start a run of this version, in this workflow's own project. The HTTP route calls
        this, so the two keep one set of rules: the store refuses a second live run of the
        workflow with ``WorkflowRunInProgressError``, every refused value comes back in one
        ``InvalidRunValuesError``, and a ``NetworkRef`` takes the network's current version
        alone. ``idempotency_key`` makes a retried start answer the first run.

        The code the run writes is the code this version stores, because ``open`` parses the
        stored text with ``parse_generated_text``, which takes the generated text alone. An
        edit made to ``workflow`` since does not reach the run.
        """
        arguments = RunArguments(
            self.key.project,
            values,
            solve_params or {},
            workflow_version_id=self.version.version_id,
            up_to=up_to,
        )
        return run_workflow(self._version_graph, arguments, idempotency_key=idempotency_key)

    def run_from(
        self,
        earlier: WorkflowRun,
        step_key: str,
        /,
        *,
        up_to: str | None = None,
        solve_params: Mapping[str, Mapping[str, JsonValue]] | None = None,
        idempotency_key: str | None = None,
        **values: object,
    ) -> WorkflowRun:
        """Start a run of this version from the step, the pass or the loop that ``step_key``
        names, reusing what ``earlier`` recorded before it. ``Workflow.run_from`` holds the
        rules. This call adds that the run is of this stored version, and that ``earlier``
        must be a run of this workflow."""
        arguments = RunFromArguments(
            step_key,
            values,
            solve_params,
            up_to,
            project=self.key.project,
            workflow_version_id=self.version.version_id,
        )
        return run_workflow_from(
            self._version_graph, earlier, arguments, idempotency_key=idempotency_key
        )


@dataclass(frozen=True)
class ProjectWorkflows:
    """The workflows of one project. Build one with ``ProjectWorkflows.get(project)``."""

    project: str
    warehouse: WorkflowWarehouse
    object_store: ObjectStore

    @classmethod
    def get(cls, project: str) -> ProjectWorkflows:
        """Raises ProjectNotFoundError for a project that does not exist, and
        ReservedProjectError for the unassigned project, which holds no workflow."""
        if Project.get(project).is_reserved:
            raise ReservedProjectError(project)
        return cls(project, get_warehouse().workflows, get_object_store())

    def add(self, workflow: Workflow, *, title: str, description: str = "") -> StoredWorkflow:
        """Store a workflow's first version. Raises WorkflowAlreadyExistsError if the name
        is taken."""
        graph = workflow._graph
        written = self._write_code(graph)
        record = self.warehouse.add(self._build_save(graph, written, title, description))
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
        written = self._write_code(graph)
        record = self.warehouse.save(
            self._build_save(graph, written, title, description),
            expected_version_id=expected_version_id,
        )
        return _build_stored(record, workflow.copy())

    def open(self, name: str, *, version_id: VersionId = VersionId.LATEST) -> StoredWorkflow:
        """The stored workflow at ``version_id``, the current version by default.

        Named for what the modeller does, and not ``get``, which this class already uses
        to answer the workflows of a project.

        Raises the parser's error when the stored code no longer reads back, which a step
        package that is gone or changed can cause. ``read_code`` answers the text either
        way (#1438, decision 11).
        """
        record = self.warehouse.get(self._build_key(name), version_id=version_id)
        graph = parse_generated_text(self._read_code(record.version))
        return _build_stored(record, Workflow._build_around(graph))

    def get_record(self, name: str, *, version_id: VersionId = VersionId.LATEST) -> WorkflowRecord:
        """The version facts alone, which read whether or not the code still parses."""
        return self.warehouse.get(self._build_key(name), version_id=version_id)

    def read_code(self, name: str, *, version_id: VersionId = VersionId.LATEST) -> str:
        """The stored module's text, which reads whether or not it still parses."""
        record = self.warehouse.get(self._build_key(name), version_id=version_id)
        return self._read_code(record.version)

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

        Raises WorkflowAlreadyExistsError when the project holds ``to_name``, and
        WorkflowChangedError when the workflow moved on, as ``save`` does.
        """
        return self.warehouse.rename(
            self._build_key(name),
            validate_workflow_name(to_name),
            expected_version_id=expected_version_id,
        )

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
        (#1438, decision 8). Its first version records ``copied_from``.
        """
        source = self.warehouse.get(self._build_key(name), version_id=version_id)
        graph = replace(
            parse_generated_text(self._read_code(source.version)),
            name=validate_workflow_name(to_name),
        )
        written = self._write_code(graph)
        record = self.warehouse.add(
            self._build_save(graph, written, title or source.version.title, ""),
            copied_from=WorkflowCopiedFrom(
                project=self.project, workflow=name, version_id=source.version.version_id
            ),
        )
        return _build_stored(record, Workflow._build_around(graph))

    def _build_save(
        self, graph: WorkflowGraph, code_hash: str, title: str, description: str
    ) -> WorkflowSave:
        return WorkflowSave(
            key=self._build_key(graph.name),
            code_hash=code_hash,
            title=title,
            description=description,
        )

    def _build_key(self, name: str) -> WorkflowKey:
        return WorkflowKey(self.project, name)

    def _write_code(self, graph: WorkflowGraph) -> str:
        """Answers the hash. The text is the one a run of the same workflow writes, so a
        run and a version share one object."""
        text = build_module_text(graph, f"{build_python_name(graph.name)}.py")
        return write_module_text(self.object_store, text)

    def _read_code(self, version: WorkflowVersionInfo) -> str:
        return read_module_text(self.object_store, version.code_hash)


def _build_stored(record: WorkflowRecord, workflow: Workflow) -> StoredWorkflow:
    return StoredWorkflow(
        record.key, workflow, record.version, record.version_count, workflow._graph
    )
