from __future__ import annotations

import logging
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace

from pydantic import JsonValue
from tz_ps_datawarehouse import (
    WorkflowChangedError,
    WorkflowRunFilter,
    WorkflowRunInProgressError,
    WorkflowRunStore,
    WorkflowWarehouse,
)
from tz_ps_models import (
    VersionId,
    WorkflowCopiedFrom,
    WorkflowKey,
    WorkflowRecord,
    WorkflowSave,
    WorkflowVersionInfo,
)

from tz_ps_conductor import Project
from tz_ps_conductor.dependencies import get_warehouse, get_workflow_run_store
from tz_ps_workflow._generator import build_stored_module_text
from tz_ps_workflow._graph import WorkflowGraph
from tz_ps_workflow._import_parser import is_parsable_module
from tz_ps_workflow._imports import iterate_imported_names
from tz_ps_workflow._launch import (
    RunArguments,
    RunFromArguments,
    build_required_steps,
    run_workflow,
    run_workflow_from,
)
from tz_ps_workflow._module_names import validate_module_names
from tz_ps_workflow._module_parser import parse_generated_text
from tz_ps_workflow._names import validate_stored_workflow_name
from tz_ps_workflow._registry import STEP_ENTRY_POINT_GROUP, discover_step_modules
from tz_ps_workflow._run import WorkflowRun
from tz_ps_workflow._workflow import Workflow
from tz_ps_workflow.errors import UnknownStepError

logger = logging.getLogger(__name__)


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
        /,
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
        alone. ``idempotency_key`` makes a retried start answer the first run. A fresh start
        through a handle opened before a rename raises ``WorkflowNotFoundError``, or
        ``WorkflowChangedError`` once another workflow holds the name; open it again.

        The code the run writes is the code this version stores, because ``open`` parses the
        stored text with ``parse_generated_text``, which takes the generated text alone. An
        edit made to ``workflow`` since does not reach the run.
        """
        arguments = RunArguments(
            self.key.project,
            values,
            solve_params or {},
            self.version.version_id,
            up_to=up_to,
            workflow_name=self.key.name,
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
        must be a run of a version of this workflow: it raises
        ``EarlierRunOfAnotherWorkflowError`` for a run of another project's workflow of this
        name, and ``EarlierRunNotStoredError`` for a run of a builder that no project
        stores."""
        arguments = RunFromArguments(
            step_key,
            values,
            solve_params,
            up_to,
            project=self.key.project,
            workflow_name=self.key.name,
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
    runs: WorkflowRunStore

    @classmethod
    def get(cls, project: str) -> ProjectWorkflows:
        """Raises ProjectNotFoundError for a project that does not exist."""
        Project.get(project)
        return cls(project, get_warehouse().workflows, get_workflow_run_store())

    def build_stored_code(self, workflow: Workflow) -> str:
        """The code a create of ``workflow`` would store, refused as the create would refuse
        it. Writes nothing. Raises ``SyntaxError`` or ``RecursionError`` for a workflow whose
        module Python cannot read, as ``add`` and ``save`` do before they write."""
        graph = workflow._graph
        validate_stored_workflow_name(graph.name)
        return _build_code(graph)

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
        moved_from: str | None = None,
    ) -> StoredWorkflow:
        """Store a new version on top of ``expected_version_id``.

        The key is ``workflow``'s own name: one workflow has one name everywhere
        (#1438, decision 8), so a builder renamed since it was opened names a workflow
        that does not exist, and this raises WorkflowNotFoundError.

        ``moved_from`` is the name the workflow is stored under, where this save also moves
        it there and then: the move and the version are one write, so a refused save leaves
        the workflow under ``moved_from`` at the version the caller read. It raises
        WorkflowAlreadyExistsError when the project holds the builder's name. The runs of the
        workflow's versions follow it after the write, and a live run refuses the move, as
        ``rename`` describes.

        Raises WorkflowChangedError when the workflow moved on, whose message tells the
        modeller to reload.
        """
        graph = workflow._graph
        if moved_from is not None:
            # The builder's name is the destination of the move, so it is a name a stored
            # workflow is taking for the first time.
            validate_stored_workflow_name(graph.name)
        if moved_from is not None and moved_from != graph.name:
            self._validate_no_live_run(moved_from, expected_version_id)
        record = self.warehouse.save(
            self._build_save(graph, title, description),
            expected_version_id=expected_version_id,
            moved_from=moved_from,
        )
        if moved_from is not None and moved_from != graph.name:
            self._rename_the_runs(moved_from, graph.name)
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
        return _build_stored(record, Workflow._build_around(replace(graph, name=key.name)), graph)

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

        The runs of the workflow's versions, and their saved step outputs, then move to
        ``to_name`` too; a run of no stored version keeps the name it ran under. The workflow
        and its runs can sit in separate stores, so this is a second write: one that fails is
        logged and leaves the runs under ``name``. A live run would make the one-live-run
        guard refuse that write, so a workflow with one is not moved: this raises
        WorkflowRunInProgressError. A run that starts between the two writes is not caught.

        Raises WorkflowAlreadyExistsError when the project holds ``to_name``,
        WorkflowChangedError when the workflow moved on, as ``save`` does, and
        ReservedNameError for a name the generated module already holds.
        """
        key = self._build_key(name)
        moved = validate_stored_workflow_name(to_name)
        self._validate_the_new_name_is_free_in_the_module(key, moved, expected_version_id)
        self._validate_no_live_run(name, expected_version_id)
        record = self.warehouse.rename(key, moved, expected_version_id=expected_version_id)
        self._rename_the_runs(name, moved)
        return record

    def _validate_no_live_run(self, name: str, expected_version_id: VersionId) -> None:
        # A stale caller is told to reload before it is told of a run it has not seen.
        _validate_the_source_version(
            self._build_key(name), self.warehouse.get(self._build_key(name)), expected_version_id
        )
        live = WorkflowRunFilter(project=self.project, workflow_name=name, is_live=True)
        for run in self.runs.list(live):
            if run.request.workflow_version_id is not None and not run.status.is_terminal:
                raise WorkflowRunInProgressError(self._build_key(name), run.run_id)

    def _rename_the_runs(self, from_name: str, to_name: str) -> None:
        try:
            version_ids = [
                version.version_id
                for version in self.warehouse.list_versions(self._build_key(to_name))
            ]
            self.runs.rename_workflow(self.project, from_name, to_name, version_ids)
        except Exception:
            logger.exception(
                "the runs of workflow %r in project %r stay under that name after its move to %r",
                from_name,
                self.project,
                to_name,
            )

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
        expected_version_id: VersionId | None = None,
    ) -> StoredWorkflow:
        """Store ``version_id`` of ``name`` as the first version of ``to_name``.

        The copy's code holds its own name, so its hash differs from the source's
        (#1438, decision 8). Its first version records ``copied_from``, and takes the
        source version's title and description where the caller gives none.

        ``expected_version_id`` is the version the caller read, and must be the version the
        copy takes. A copy of the current version then takes the one the caller saw, rather
        than one another writer saved since, and raises WorkflowChangedError when they
        differ (#1438, decision 5).
        """
        key = self._build_key(name)
        source = self.warehouse.get(key, version_id=version_id)
        _validate_the_source_version(key, source, expected_version_id)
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
        return WorkflowSave(
            key=self._build_key(graph.name),
            code=_build_code(graph),
            title=title,
            description=description,
        )

    def _build_key(self, name: str) -> WorkflowKey:
        return WorkflowKey(self.project, name)


def _build_code(graph: WorkflowGraph) -> str:
    validate_module_names(graph)
    _validate_every_step_is_installed(graph)
    _validate_every_import_is_announced(graph)
    code = build_stored_module_text(graph)
    # The generator nests a block per condition, and Python reads at most 100 levels.
    compile(code, "<workflow>", "exec")
    return code


def _validate_the_source_version(
    key: WorkflowKey, source: WorkflowRecord, expected: VersionId | None
) -> None:
    if expected is not None and source.version.version_id != expected:
        raise WorkflowChangedError(key, expected, source.version.version_id)


def _validate_every_step_is_installed(graph: WorkflowGraph) -> None:
    """``open`` parses the stored text, and the parser refuses an import no entry point
    announces, so a version stored with such a step could never be read back."""
    build_required_steps(graph)


def _validate_every_import_is_announced(graph: WorkflowGraph) -> None:
    """The builder takes a class of any module that holds a step, so that a workflow can be
    built before its package is installed, but the parser reads an import from an announced
    module alone."""
    announced = discover_step_modules()
    for module, name in iterate_imported_names(graph):
        if not is_parsable_module(module, announced):
            raise UnknownStepError(
                f"the module imports {name!r} from {module!r}, which no "
                f"{STEP_ENTRY_POINT_GROUP} entry point announces, so the stored code could not "
                "be read back"
            )


def _build_stored(
    record: WorkflowRecord, workflow: Workflow, version_graph: WorkflowGraph | None = None
) -> StoredWorkflow:
    """``version_graph`` is the graph of the version's own code, which differs from
    ``workflow``'s only after a rename: the builder carries the new name for the next save,
    and a run of this version writes the code the version stores."""
    return StoredWorkflow(
        record.key,
        workflow,
        record.version,
        record.version_count,
        workflow._graph if version_graph is None else version_graph,
    )
