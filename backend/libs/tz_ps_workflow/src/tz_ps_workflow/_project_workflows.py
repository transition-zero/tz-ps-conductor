from __future__ import annotations

from collections.abc import Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass, field, replace

from pydantic import JsonValue
from tz_ps_datawarehouse import WorkflowChangedError, WorkflowNotFoundError, WorkflowWarehouse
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
from tz_ps_workflow._definition_edits import DroppedValue
from tz_ps_workflow._edit_operations import EditOperation, FinishCheckId
from tz_ps_workflow._generator import build_stored_module_text
from tz_ps_workflow._graph import WorkflowGraph
from tz_ps_workflow._graph_editor import Pin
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
from tz_ps_workflow._read_guard import RewiredRead
from tz_ps_workflow._registry import STEP_ENTRY_POINT_GROUP, discover_step_modules
from tz_ps_workflow._run import WorkflowRun
from tz_ps_workflow._workflow import Workflow
from tz_ps_workflow._workflow_edit import build_edited_workflow
from tz_ps_workflow._workflow_so_far import BuildOperation
from tz_ps_workflow.errors import UnknownStepError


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
    _warehouse: WorkflowWarehouse = field(repr=False, compare=False)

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
        alone. ``idempotency_key`` makes a retried start answer the first run.

        The code the run writes is the code this version stores, because ``open`` parses the
        stored text with ``parse_generated_text``, which takes the generated text alone. An
        edit made to ``workflow`` since does not reach the run.
        """
        versions = self._read_versions()
        arguments = RunArguments(
            self.key.project,
            values,
            solve_params or {},
            self.version.version_id,
            up_to=up_to,
            workflow_name=self.key.name,
            workflow_first_version_id=versions[0].version_id,
            workflow_version_ids=frozenset(version.version_id for version in versions),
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
        versions = self._read_versions()
        arguments = RunFromArguments(
            step_key,
            values,
            solve_params,
            up_to,
            project=self.key.project,
            workflow_name=self.key.name,
            workflow_version_id=self.version.version_id,
            workflow_first_version_id=versions[0].version_id,
            workflow_version_ids=frozenset(version.version_id for version in versions),
        )
        return run_workflow_from(
            self._version_graph, earlier, arguments, idempotency_key=idempotency_key
        )

    def _read_versions(self) -> Sequence[WorkflowVersionInfo]:
        """Every version of the workflow that holds this version. Its first, which no rename
        changes, keys the guard of one live run for each workflow. The list holding this
        version is the one read: a rename and a new workflow under this name between two
        reads would otherwise pair this version with the new workflow's first. Raises
        WorkflowNotFoundError when no workflow of the project holds this version."""
        version_id = self.version.version_id
        for key in self._iterate_keys_that_may_hold_the_version():
            try:
                versions = self._warehouse.list_versions(key)
            except WorkflowNotFoundError:
                continue
            if any(version.version_id == version_id for version in versions):
                return versions
        raise WorkflowNotFoundError(self.key)

    def _iterate_keys_that_may_hold_the_version(self) -> Iterator[WorkflowKey]:
        """This workflow's own key first, since it holds the version unless a rename moved
        it."""
        yield self.key
        for record in self._warehouse.list(self.key.project):
            if record.key != self.key:
                yield record.key


@dataclass(frozen=True)
class EditedWorkflow:
    """``given_ids`` holds the id of each node and each finished-when test that the edit added
    and ``stored`` holds, in the order of the operations that added them. ``rewired`` holds
    each read that another node supplies now, ``pinned`` each read that the edit wrote out to
    keep, and ``dropped`` each plain value that a call gave a parameter that the edit removed."""

    stored: StoredWorkflow
    given_ids: tuple[str | FinishCheckId, ...]
    rewired: tuple[RewiredRead, ...]
    pinned: tuple[Pin, ...]
    dropped: tuple[DroppedValue, ...]


@dataclass(frozen=True)
class WorkflowListing:
    records: Sequence[WorkflowRecord]
    names_by_version: dict[str, str]


# Each attempt costs one read of the listing and one of each workflow's versions.
_LISTING_ATTEMPTS = 3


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

    def read_names_by_version(self) -> dict[str, str]:
        """Each version of the project's stored workflows, to the name its workflow is stored
        under now. A run records the name its workflow had when it started, and a rename keeps
        every version, so this is the name a run of one of them reads under."""
        return self.read_listing().names_by_version

    def read_listing(self) -> WorkflowListing:
        """The stored workflows and the name of each of their versions, as one listing. A
        workflow's version list must hold the head the listing read, or a rename and a new
        workflow under the old name between the two reads would give the old workflow's
        versions no name and its runs to the new one; the whole listing is read again then. A
        project renamed that often for ``_LISTING_ATTEMPTS`` reads answers the last read."""
        for _ in range(_LISTING_ATTEMPTS):
            listing, is_whole = self._read_listing_once()
            if is_whole:
                break
        return listing

    def _read_listing_once(self) -> tuple[WorkflowListing, bool]:
        records = self.list()
        names: dict[str, str] = {}
        is_whole = True
        for record in records:
            try:
                versions = self.warehouse.list_versions(record.key)
            except WorkflowNotFoundError:
                is_whole = False
                continue
            if all(version.version_id != record.version.version_id for version in versions):
                is_whole = False
                continue
            names.update((version.version_id, record.key.name) for version in versions)
        return WorkflowListing(records, names), is_whole

    def read_name_of_version(self, version_id: str, recorded_name: str) -> str:
        """The name the workflow holding ``version_id`` is stored under now, or
        ``recorded_name`` when no stored workflow of the project holds it. The workflow under
        ``recorded_name`` is asked first, since it holds the version unless a rename moved it."""
        try:
            versions = self.list_versions(recorded_name)
        except WorkflowNotFoundError:
            versions = ()
        if any(version.version_id == version_id for version in versions):
            return recorded_name
        return self.read_names_by_version().get(version_id, recorded_name)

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
        return self._build_stored(record, workflow.copy())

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
        WorkflowAlreadyExistsError when the project holds the builder's name.

        Raises WorkflowChangedError when the workflow moved on, whose message tells the
        modeller to reload.
        """
        graph = workflow._graph
        if moved_from is not None:
            # The builder's name is the destination of the move, so it is a name a stored
            # workflow is taking for the first time.
            validate_stored_workflow_name(graph.name)
        record = self.warehouse.save(
            self._build_save(graph, title, description),
            expected_version_id=expected_version_id,
            moved_from=moved_from,
        )
        return self._build_stored(record, workflow.copy())

    def edit(
        self,
        name: str,
        operations: Iterable[EditOperation | BuildOperation],
        *,
        expected_version_id: VersionId,
        title: str,
        description: str = "",
    ) -> EditedWorkflow:
        """Apply ``operations`` in order to the current version, which must be
        ``expected_version_id``, and store the result as one version. A refusal of any
        operation, or of the workflow they build, stores nothing.

        A node that names no input reads what stands above it, so a node put between two joins
        their chain, and one taken out leaves its readers what it read. ``Readers.KEEP`` pins
        the node below a new one to what it read before. Raises ``WorkflowEditError`` for an
        operation that cannot be applied, for a read by name of a removed node, for a read of
        a removed variable or parameter, and for any other read that would change in a node
        that no operation names. Raises WorkflowChangedError when the workflow moved on, as
        ``save`` does."""
        record = self.get_record(name)
        _validate_the_source_version(record.key, record, expected_version_id)
        opened = self.open(name, version_id=expected_version_id)
        edit = build_edited_workflow(opened.workflow._graph, operations)
        stored = self.save(
            edit.workflow,
            title=title,
            expected_version_id=expected_version_id,
            description=description,
        )
        return EditedWorkflow(
            stored, edit.given_ids, edit.reads.rewired, edit.reads.pinned, edit.dropped
        )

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
        return self._build_stored(
            record, Workflow._build_around(replace(graph, name=key.name)), graph
        )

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
        return self._build_stored(record, Workflow._build_around(graph))

    def _build_save(self, graph: WorkflowGraph, title: str, description: str) -> WorkflowSave:
        return WorkflowSave(
            key=self._build_key(graph.name),
            code=_build_code(graph),
            title=title,
            description=description,
        )

    def _build_stored(
        self,
        record: WorkflowRecord,
        workflow: Workflow,
        version_graph: WorkflowGraph | None = None,
    ) -> StoredWorkflow:
        """``version_graph`` is the graph of the version's own code, which differs from
        ``workflow``'s only after a rename: the builder carries the new name for the next
        save, and a run of this version writes the code the version stores."""
        return StoredWorkflow(
            record.key,
            workflow,
            record.version,
            record.version_count,
            workflow._graph if version_graph is None else version_graph,
            self.warehouse,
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
