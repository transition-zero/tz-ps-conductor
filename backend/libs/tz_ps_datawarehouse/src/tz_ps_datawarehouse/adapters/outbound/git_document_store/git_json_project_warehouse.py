"""Git-backed ProjectWarehouse adapter: one git repository per warehouse
root (shared with a GitJsonNetworkWarehouse passed in at construction),
one ref per project (refs/tz-ps-warehouse/projects/<name>/current).

Projects have no version-history Protocol surface (matching the JSON
adapter), but every write is still committed for an audit trail. Git is
the sole source of truth for content; every write also publishes it through
``_json_mirror.ProjectMirror`` into the layout JsonProjectWarehouse reads, so a project
is readable there with no separate step.

Construction reconciles the mirror in both directions, as the network adapter does -
see ``_reconcile_a_missing_mirror`` below, which runs after that adapter's own.
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from functools import partial
from pathlib import Path

from tz_ps_models import NetworkRecord, ProjectAlias, ProjectModel, ProjectRecord

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound._stored_project import ProjectTally, StoredProject
from tz_ps_datawarehouse.adapters.outbound.git_document_store import (
    _git,
    _git_network_rename,
    _git_rename,
    _json_rename,
    _project_gate,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._json_mirror import (
    NetworkMirror,
    ProjectMirror,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._json_rename import RenameIntent
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    PROJECTS_DIRECTORY,
    build_project_directory_from_segment,
    build_project_record_path_from_segment,
    discard_orphaned_views,
    discard_views,
    encode_project_segment,
    list_workflow_record_paths,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._project_networks import (
    get_existing_project_name,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_network_warehouse import (
    GitJsonNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_workflow_warehouse import (
    GitJsonWorkflowWarehouse,
)
from tz_ps_datawarehouse.errors import (
    GitCommandError,
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    ProjectHasWorkflowsError,
    ProjectNotFoundError,
)
from tz_ps_datawarehouse.warehouse import (
    ProjectWarehouse,
    find_renamed_project,
    validate_renameable,
)

logger = logging.getLogger(__name__)


class GitJsonProjectWarehouse(ProjectWarehouse):
    def __init__(
        self,
        root: Path,
        networks: GitJsonNetworkWarehouse,
        workflows: GitJsonWorkflowWarehouse | None = None,
    ) -> None:
        """``workflows`` defaults to one over the same root; see
        ``JsonProjectWarehouse.__init__``."""
        _git.validate_git_installed()
        self._index = networks.index
        _git.create_repository_if_absent(
            root,
            before_the_scan=partial(_git_rename.finish_every_pending_rename, index=self._index),
        )
        self._root = root
        self._workflows = workflows or _git_rename.build_git_workflows(root)
        self._reads = networks.reads if networks.reads.root == root else _git.CachedReads(root)
        self._networks = networks
        self._mirror = ProjectMirror(root)
        self._network_mirror = NetworkMirror(root)
        self._reconcile_a_missing_mirror()

    def _reconcile_a_missing_mirror(self) -> None:
        """See ``GitJsonNetworkWarehouse._reconcile_a_missing_mirror``, which this
        mirrors for projects - including running after it, since the network
        warehouse this takes as an argument has already reconciled its own records
        by the time this is reached, so the network count read below is current.

        One difference: a project whose networks git still holds is kept, with a
        warning, rather than deleted. Both adapters' ``delete()`` refuse a project
        holding networks or delete the networks first, so a NON_VERSIONED delete cannot
        have produced this state - the record was removed some other way, and honouring
        it would leave those networks under a project that no longer exists, which
        ``NetworkWarehouse.add`` itself refuses to create.
        """
        held_refs = _git.read_project_refs(self._root)
        mirror_root = self._root / PROJECTS_DIRECTORY
        markers = _git.read_published_mirror_markers(
            self._root,
            [((segment,), refs) for segment, refs in held_refs.items()],
            reader=self._reads.reader,
        )
        # See GitJsonNetworkWarehouse: operator signal only, since by the time this
        # runs the network pass may have recreated the root by publishing a record of
        # its own. What each record is judged on is its own directory, below.
        if markers and not mirror_root.is_dir():
            logger.error(
                "the NON_VERSIONED mirror root %s is unavailable; keeping every git project "
                "record that was mirrored before rather than reading its absence as a deletion",
                mirror_root,
            )
        for segment, refs in held_refs.items():
            if refs.current is None:
                continue
            held = build_project_record_path_from_segment(self._root, segment).exists()
            marker = markers.get((segment,))
            if held and (marker is None or marker.commit_sha == refs.current):
                continue
            if (
                not held
                and marker is not None
                and not build_project_directory_from_segment(self._root, segment).is_dir()
            ):
                # This project's own directory, and before the lock - see
                # GitJsonNetworkWarehouse for both reasons. `JsonProjectWarehouse`
                # unlinks the document and leaves the directory, so its absence means
                # the tree went rather than the project.
                continue
            project = self._read_project_at_commit(segment, refs.current)
            with self._mirror.hold(project.name):
                if not self.exists(project.name):
                    continue
                if build_project_record_path_from_segment(self._root, segment).exists() != held:
                    continue
                if held or marker is None:
                    self._publish(project, segment, refs.current)
                else:
                    self._commit_the_deletion(project, segment, refs.current)

    def _publish(self, project: ProjectModel, segment: str, commit_sha: str) -> None:
        mtime_ns = self._mirror.save_project(
            self._read_stored_project_at_commit(segment, commit_sha)
        )
        _git.record_mirror_publish(
            self._root,
            _git.build_project_mirror_ref(segment),
            mtime_ns,
            commit_sha,
            writer=self._reads.writer,
        )
        logger.info("published project %r where NON_VERSIONED reads it", project.name)

    def _commit_the_deletion(self, project: ProjectModel, segment: str, commit_sha: str) -> None:
        name = project.name
        remaining = self._networks.list(name)
        if remaining:
            # Keeping it in git is only half the repair: the mirror is the side that
            # lost the record, and leaving it lost puts *that* backend in the state
            # this branch exists to avoid - a network under a project that is not
            # there. A NON_VERSIONED delete cannot reach here on its own, since it
            # removes a project's networks before the project, so the record went some other way
            # and publishing it back is what makes the two agree again.
            logger.warning(
                "project %r was deleted where NON_VERSIONED reads it, but git still holds "
                "%d network(s) in it; keeping the project and publishing it back",
                name,
                len(remaining),
            )
            self._publish(project, segment, commit_sha)
            return
        logger.info(
            "project %r was deleted where NON_VERSIONED reads it; carrying that deletion into git",
            name,
        )
        _git.delete_refs(
            self._root,
            [
                GitJsonProjectWarehouse.build_project_current_ref(segment),
                _git.build_project_mirror_ref(segment),
            ],
            writer=self._reads.writer,
        )

    @classmethod
    def build_projects_ref(cls) -> str:
        return _project_gate.build_projects_ref()

    @classmethod
    def build_project_current_ref(cls, name_segment: str) -> str:
        return _project_gate.build_project_current_ref(name_segment)

    def _commit_project(
        self, project: ProjectModel, *, title: str, expected: str | None
    ) -> StoredProject:
        """``expected`` is the sha the ref must still hold, or None to write unguarded.

        A create passes ``_git.UNBORN`` so a second creator is refused rather than
        silently overwriting the first. An update passes None: ProjectWarehouse.update
        writes in place and documents no conflict, and the JSON adapter lets the last
        writer win, so guarding here would make the two adapters disagree.

        The only method every write goes through - create and update - so it is
        where the mirror publishes: held across the ref transaction and the mirror write, so the two
        move together for this record.
        """
        segment = encode_project_segment(project.name)
        content = project.model_dump_json(indent=2) + "\n"
        writer = self._reads.writer
        blob_sha = _git.write_object(self._root, content.encode("utf-8"), writer=writer)
        tree_sha = _git.write_tree(self._root, {f"{segment}.json": blob_sha}, writer=writer)
        ref = GitJsonProjectWarehouse.build_project_current_ref(segment)
        with self._mirror.hold(project.name):
            commit_sha = self._commit_project_onto(ref, tree_sha, title)
            self._point_ref_at(project, ref, commit_sha, expected if expected is not None else "")
            stored = self._read_stored_project_at_commit(segment, commit_sha)
            mtime_ns = self._mirror.save_project(stored)
            _git.record_mirror_publish(
                self._root,
                _git.build_project_mirror_ref(segment),
                mtime_ns,
                commit_sha,
                writer=self._reads.writer,
            )
        return stored

    def _commit_project_onto(self, ref: str, tree_sha: str, title: str) -> str:
        parent_sha = _git.find_ref_sha(self._root, ref, reader=self._reads.reader)
        version_number = 1
        if parent_sha is not None:
            version_number = self._reads.read_commit_metadata(parent_sha).version_number + 1
        return _git.commit_tree(
            self._root,
            tree_sha,
            parent_sha,
            title,
            "",
            version_number,
            identity=self._reads.read_commit_identity(),
            writer=self._reads.writer,
        )

    def _point_ref_at(
        self, project: ProjectModel, ref: str, commit_sha: str, expected: str
    ) -> None:
        try:
            _git.update_refs(
                self._root, [_git.RefUpdate(ref, commit_sha, expected)], writer=self._reads.writer
            )
        except GitCommandError:
            self._validate_no_duplicate_project(project, ref, expected)
            raise

    def _validate_no_duplicate_project(
        self, project: ProjectModel, ref: str, expected: str
    ) -> None:
        """Read the ref back rather than parse git's message. Returning means git failed
        for its own reasons, and the caller rethrows.
        """
        found = _git.find_ref_sha(self._root, ref, reader=self._reads.reader) or _git.UNBORN
        # The caller asserted the project was absent and it is now present, so another
        # writer created it. Without this the race is a 500 rather than a 409.
        if found != expected and expected == _git.UNBORN:
            raise_logged(logger, ProjectAlreadyExistsError(project.name))

    def create(self, project: ProjectModel) -> ProjectRecord:
        self._finish_every_pending_rename(project.name)
        while (stored := self._create_unless_a_rename_is_pending(project)) is None:
            self._finish_every_pending_rename(project.name)
        logger.info("created project %r", project.name)
        return stored.build_record(None)

    def _create_unless_a_rename_is_pending(self, project: ProjectModel) -> StoredProject | None:
        """None, having written nothing, for a rename naming ``project`` stopped since the
        caller finished the pending ones: its roll-forward would take the new project for
        its source. Finishing it takes the project locks, so the caller does that above
        this one."""
        ref = GitJsonProjectWarehouse.build_project_current_ref(
            encode_project_segment(project.name)
        )
        with self._mirror.hold(project.name):
            if _git_rename.is_a_rename_pending_naming(self._root, project.name):
                return None
            if _git.find_ref_sha(self._root, ref, reader=self._reads.reader) is not None:
                raise_logged(logger, ProjectAlreadyExistsError(project.name))
            return self._commit_project(project, title="Create project", expected=_git.UNBORN)

    def update(self, project: ProjectModel) -> ProjectRecord:
        self._finish_every_pending_rename(project.name)
        # The write itself is deliberately unguarded (see _commit_project), so this
        # existence check is the only thing standing between it and recreating a
        # project a concurrent delete just removed - held in the same lock
        # _commit_project reenters, so a delete cannot land between the two.
        ref = GitJsonProjectWarehouse.build_project_current_ref(
            encode_project_segment(project.name)
        )
        with self._mirror.hold(project.name):
            if _git.find_ref_sha(self._root, ref, reader=self._reads.reader) is None:
                raise_logged(logger, ProjectNotFoundError(project.name))
            stored = self._commit_project(project, title="Update project", expected=None)
        logger.info("updated project %r", project.name)
        return stored.build_record(self._read_tally(project.name))

    def _finish_every_pending_rename(self, *names: str) -> None:
        """A write naming a project calls this first: another process may have stopped
        mid-rename."""
        _git_rename.finish_the_pending_renames_naming(
            self._root, self._mirror, *names, index=self._index
        )

    def rename(self, old: str, new_name: str, *, description: str | None = None) -> ProjectRecord:
        # After the pending renames, which can create `old`; before any lock, whose file
        # would create an absent project's directory.
        self._finish_every_pending_rename(old, new_name)
        _git_network_rename.rename_every_pending_network(self._root, old, index=self._index)
        if not self.exists(old):
            raise_logged(logger, ProjectNotFoundError(old))
        validate_renameable(logger, old, new_name, description)
        if old == new_name:
            current = self.get(old)
            if description is None or description == current.project.description:
                return current
            return self.update(ProjectModel(name=old, description=description))
        while (
            stored := self._start_unless_a_rename_is_pending(old, new_name, description)
        ) is None:
            self._finish_every_pending_rename(old, new_name)
        logger.info("renamed project %r to %r", old, new_name)
        return stored.build_record(self._read_tally(new_name))

    def _start_unless_a_rename_is_pending(
        self, old: str, new_name: str, description: str | None
    ) -> StoredProject | None:
        """None, having written nothing, for a rename naming either project stopped since
        the caller finished the pending ones.

        Started over such a rename, this one would move its records onto the ones that
        rename left behind, and the destination's own project record is not yet there to
        refuse it. Finishing it takes both projects' locks, so the caller does that
        outside this one, as ``delete`` does.
        """
        moves = _git_rename.build_network_moves(self._root, old, new_name, reads=self._reads)
        with _json_rename.hold_both_projects(self._root, old, new_name):
            if _git_rename.is_a_rename_pending_naming(self._root, old, new_name):
                return None
            if not self.exists(old):
                raise_logged(logger, ProjectNotFoundError(old))
            if self.exists(new_name):
                raise_logged(logger, ProjectAlreadyExistsError(new_name))
            intent = RenameIntent(
                old=old, new=new_name, renamed_at=datetime.now(UTC), description=description
            )
            discard_orphaned_views(self._root, new_name)
            return _git_rename.rename(
                self._root,
                self._mirror,
                intent,
                moves,
                index=self._index,
            )

    def find_renamed_project(self, name: str, *, as_of: datetime) -> str | None:
        return find_renamed_project(_git_rename.read_aliases(self._root), name, as_of=as_of)

    def list_aliases(self) -> list[ProjectAlias]:
        return _git_rename.read_aliases(self._root)

    def get(self, name: str) -> ProjectRecord:
        segment = encode_project_segment(name)
        current_sha = _git.find_ref_sha(
            self._root,
            GitJsonProjectWarehouse.build_project_current_ref(segment),
            reader=self._reads.reader,
        )
        if current_sha is None:
            raise_logged(logger, ProjectNotFoundError(name))
        logger.debug("read project %r", name)
        stored = self._read_stored_project_at_commit(segment, current_sha)
        return stored.build_record(self._read_tally(name))

    def _read_tally(self, name: str) -> ProjectTally | None:
        return self._networks.read_project_tallies(name).get(name)

    def _read_project_at_commit(self, segment: str, commit_sha: str) -> ProjectModel:
        content = self._reads.read_blob_at_path(commit_sha, f"{segment}.json")
        return ProjectModel.model_validate_json(content)

    def _read_stored_project_at_commit(self, segment: str, commit_sha: str) -> StoredProject:
        return _git.read_stored_project(self._reads, segment, commit_sha)

    def delete(self, name: str, *, cascade: bool = False) -> None:
        self._finish_every_pending_rename(name)
        if cascade:
            while not self._delete_with_every_network_unless_a_rename_is_pending(name):
                self._finish_every_pending_rename(name)
        else:
            while not self._delete_without_networks_unless_a_rename_is_pending(name):
                self._finish_every_pending_rename(name)
        logger.info("deleted project %r", name)

    def _delete_without_networks_unless_a_rename_is_pending(self, name: str) -> bool:
        """False, having deleted nothing, for a rename of ``name`` stopped since the caller
        finished the pending ones, as the cascade below refuses one.

        A rename moves the workflow documents before it moves the refs, so between the two
        a listing sees networks through their refs and no workflow at all. Without this
        check a project with workflows and no networks is deleted here, and the next
        roll-forward drops the intent, leaving the moved workflows with no project.
        """
        # See GitJsonNetworkWarehouse.delete: held across the whole of this so a
        # concurrent create/update cannot move current in between this deciding
        # what to remove and this removing it.
        with self._mirror.hold(name):
            if (
                _git.find_ref_sha(
                    self._root, _git_rename.build_intent_ref(name), reader=self._reads.reader
                )
                is not None
            ):
                return False
            ref = self._get_current_ref(name)
            remaining = self._networks.list(name)
            if remaining:
                raise_logged(logger, ProjectHasNetworksError(name, len(remaining)))
            # By path, not by record: one corrupt document would otherwise make its
            # project impossible to delete, with or without a cascade.
            held = list_workflow_record_paths(self._root, name)
            if held:
                raise_logged(logger, ProjectHasWorkflowsError(name, len(held)))
            # Removed before git's refs, not after: see GitJsonNetworkWarehouse.delete
            # - a failed removal here must not leave git with no ref for a file the
            # mirror never actually lost.
            self._mirror.discard_project(name)
            _git.delete_refs(
                self._root,
                [ref, _git.build_project_mirror_ref(encode_project_segment(name))],
                writer=self._reads.writer,
            )
        return True

    def _get_current_ref(self, name: str) -> str:
        ref = GitJsonProjectWarehouse.build_project_current_ref(encode_project_segment(name))
        if _git.find_ref_sha(self._root, ref, reader=self._reads.reader) is None:
            raise_logged(logger, ProjectNotFoundError(name))
        return ref

    def _delete_with_every_network_unless_a_rename_is_pending(self, name: str) -> bool:
        """False, having deleted nothing, for a rename of ``name`` stopped since the caller
        finished the pending ones: it still holds the old refs beside a moved mirror, and
        its roll-forward expects every one. Finishing it takes the project locks, so the
        caller does that above this one."""
        with self._mirror.hold(name):
            if (
                _git.find_ref_sha(
                    self._root, _git_rename.build_intent_ref(name), reader=self._reads.reader
                )
                is not None
            ):
                return False
            self._get_current_ref(name)
            with _git_rename.hold_every_network(self._root, name) as records:
                # The mirror records go before git's refs, as in the delete above.
                # The mirror's own listing, as it can hold a network git does not.
                for key in self._network_mirror.list(name):
                    self._network_mirror.discard_network(key)
                self._workflows.delete_every_record_in_a_cascade(name)
                self._mirror.discard_project(name)
                _git.delete_refs(
                    self._root, self._list_refs_naming(name), writer=self._reads.writer
                )
                self._index.delete_project(encode_project_segment(name))
                # After the refs, as a network's own delete does, and for every network
                # git held: one whose mirror record is missing is not in the mirror's list.
                for record in records:
                    discard_views(record)
        return True

    def _list_refs_naming(self, name: str) -> list[str]:
        """Every ref the project, its networks and its workflows hold, and every attempt
        ref, run values ref, figures ref, query answers ref and aggregates ref naming one of
        their versions.

        A workflow ref is listed here as well as deleted with its document, because a ref
        can outlive one: a write that failed part way, or a move made under
        ``NON_VERSIONED`` on the same root, leaves a ref no document names, and an add of
        that name after the project is re-created would be refused.
        """
        segment = encode_project_segment(name)
        attempts_prefix = GitJsonNetworkWarehouse.build_attempt_refs_prefix()
        beside = (
            attempts_prefix,
            _git.RUN_VALUES_REFS_PREFIX,
            _git.RUN_VALUES_BY_LABEL_REFS_PREFIX,
            _git.FIGURES_REFS_PREFIX,
            _git.QUERY_ANSWERS_REFS_PREFIX,
            _git.AGGREGATES_REFS_PREFIX,
        )
        listed = _git.list_refs(
            self._root,
            f"{GitJsonProjectWarehouse.build_projects_ref()}{segment}/",
            f"{GitJsonNetworkWarehouse.build_networks_ref()}{segment}/",
            f"{GitJsonWorkflowWarehouse.build_workflows_ref()}{segment}/",
            *beside,
        )
        held = [(ref, sha) for ref, sha in listed if not ref.startswith(beside)]
        shas = {sha for _, sha in held}
        added = _git.list_run_values_refs_naming(listed, shas)
        figures = _git.list_figures_refs_naming(listed, shas)
        answers = _git.list_query_answers_refs_naming(listed, shas)
        aggregates = _git.list_aggregates_refs_naming(listed, shas)
        return (
            [ref for ref, _ in held]
            + [ref for ref, sha in listed if ref.startswith(attempts_prefix) and sha in shas]
            + [ref for ref, _ in [*added, *figures, *answers, *aggregates]]
        )

    def exists(self, name: str) -> bool:
        ref = GitJsonProjectWarehouse.build_project_current_ref(encode_project_segment(name))
        found = _git.find_ref_sha(self._root, ref, reader=self._reads.reader) is not None
        logger.debug("exists check for project %r: %s", name, found)
        return found

    def list_network_records(self, project: str | ProjectModel) -> list[NetworkRecord]:
        name = get_existing_project_name(self.exists, project, log=logger)
        records = self._networks.read_records_in_project(name)
        logger.debug("listed network records for project %r: %d found", name, len(records))
        return records

    def list(self) -> list[ProjectRecord]:
        refs = _git.list_refs(self._root, GitJsonProjectWarehouse.build_projects_ref())
        stored = []
        for ref, sha in refs:
            if not ref.endswith("/current"):
                continue
            stored.append(self._read_stored_project_at_commit(ref.split("/")[-2], sha))
        sorted_stored = sorted(stored, key=lambda project: project.project.name)
        tallies = self._networks.read_project_tallies()
        sorted_records = [
            project.build_record(tallies.get(project.project.name)) for project in sorted_stored
        ]
        logger.debug("listed projects: %d found", len(sorted_records))
        return sorted_records
