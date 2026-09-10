"""Git-backed ProjectWarehouse adapter: one git repository per warehouse
root (shared with a GitJSONNetworkWarehouse passed in at construction),
one ref per project (refs/tz-ps-warehouse/projects/<name>/current).

Projects have no version-history Protocol surface (matching the JSON
adapter), but every write is still committed for an audit trail. Git is
the sole source of truth for content; every write also publishes it through
``_json_mirror.ProjectMirror`` into the layout JsonProjectWarehouse reads, including
the reserved unassigned project's materialize in ``get``, so a project is readable
there with no separate step.

Construction reconciles the mirror in both directions, as the network adapter does -
see ``_reconcile_a_missing_mirror`` below, which runs after that adapter's own.
"""

from __future__ import annotations

import logging
from pathlib import Path

from tz_ps_models import NetworkKey, NetworkModel, NetworkRecord, ProjectModel, VersionInfo

from tz_ps_datawarehouse._logging import log_and_raise
from tz_ps_datawarehouse.adapters.outbound import _git, _project_gate
from tz_ps_datawarehouse.adapters.outbound._json_mirror import ProjectMirror
from tz_ps_datawarehouse.adapters.outbound._paths import (
    PROJECTS_DIRECTORY,
    project_directory_at,
    project_record_at,
    project_segment,
)
from tz_ps_datawarehouse.adapters.outbound._project_networks import (
    add_network_to,
    require_existing_project,
)
from tz_ps_datawarehouse.adapters.outbound.git_json_network_warehouse import (
    GitJSONNetworkWarehouse,
)
from tz_ps_datawarehouse.errors import (
    GitCommandError,
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    ProjectNotFoundError,
)
from tz_ps_datawarehouse.warehouse import ProjectWarehouse

logger = logging.getLogger(__name__)


class GitJSONProjectWarehouse(ProjectWarehouse):
    def __init__(self, root: Path, networks: GitJSONNetworkWarehouse) -> None:
        _git.assert_git_installed()
        _git.ensure_repo(root)
        self._root = root
        self._networks = networks
        self._mirror = ProjectMirror(root)
        self._reconcile_a_missing_mirror()

    def _reconcile_a_missing_mirror(self) -> None:
        """See ``GitJSONNetworkWarehouse._reconcile_a_missing_mirror``, which this
        mirrors for projects - including running after it, since the network
        warehouse this takes as an argument has already reconciled its own records
        by the time this is reached, so the network count read below is current.

        One difference: a project whose networks git still holds is kept, with a
        warning, rather than deleted. ``ProjectHasNetworksError`` is the rule both
        adapters' ``delete()`` enforce, so a NON_VERSIONED delete cannot have
        produced this state - the record was removed some other way, and honouring
        it would leave those networks under a project that no longer exists, which
        ``add_network`` itself refuses to create.
        """
        held_refs = _git.project_refs(self._root)
        mirror_root = self._root / PROJECTS_DIRECTORY
        # See GitJSONNetworkWarehouse: operator signal only, since by the time this
        # runs the network pass may have recreated the root by publishing a record of
        # its own. What each record is judged on is its own directory, below.
        if held_refs and not mirror_root.is_dir():
            logger.error(
                "the NON_VERSIONED mirror root %s is unavailable; keeping every git project "
                "record that was mirrored before rather than reading its absence as a deletion",
                mirror_root,
            )
        markers = _git.published_mirror_markers(
            self._root, [((segment,), refs) for segment, refs in held_refs.items()]
        )
        for segment, refs in held_refs.items():
            if refs.current is None:
                continue
            held = project_record_at(self._root, segment).exists()
            marker = markers.get((segment,))
            if held and (marker is None or marker.commit_sha == refs.current):
                continue
            if (
                not held
                and marker is not None
                and not project_directory_at(self._root, segment).is_dir()
            ):
                # This project's own directory, and before the lock - see
                # GitJSONNetworkWarehouse for both reasons. `JsonProjectWarehouse`
                # unlinks the document and leaves the directory, so its absence means
                # the tree went rather than the project.
                continue
            project = self._project_at(segment, refs.current)
            with self._mirror.held(project.name):
                if not self.exists(project.name):
                    continue
                if project_record_at(self._root, segment).exists() != held:
                    continue
                if held or marker is None:
                    self._publish(project, segment, refs.current)
                else:
                    self._carry_the_deletion_into_git(project, segment, refs.current)

    def _publish(self, project: ProjectModel, segment: str, commit_sha: str) -> None:
        mtime_ns = self._mirror.put(project)
        _git.record_mirror_publish(
            self._root, _git.project_mirror_ref(segment), mtime_ns, commit_sha
        )
        logger.info("published project %r where NON_VERSIONED reads it", project.name)

    def _carry_the_deletion_into_git(
        self, project: ProjectModel, segment: str, commit_sha: str
    ) -> None:
        name = project.name
        remaining = self._networks.list(name)
        if remaining:
            # Keeping it in git is only half the repair: the mirror is the side that
            # lost the record, and leaving it lost puts *that* backend in the state
            # this branch exists to avoid - a network under a project that is not
            # there. A NON_VERSIONED delete cannot reach here on its own, since it
            # refuses a project holding networks, so the record went some other way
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
                GitJSONProjectWarehouse.project_current_ref(segment),
                _git.project_mirror_ref(segment),
            ],
        )

    @classmethod
    def projects_ref(cls) -> str:
        return _project_gate.projects_ref()

    @classmethod
    def project_current_ref(cls, name_segment: str) -> str:
        return _project_gate.project_current_ref(name_segment)

    def _commit_project(self, project: ProjectModel, *, title: str, expected: str | None) -> None:
        """``expected`` is the sha the ref must still hold, or None to write unguarded.

        A create passes ``_git.UNBORN`` so a second creator is refused rather than
        silently overwriting the first. An update passes None: ProjectWarehouse.update
        writes in place and documents no conflict, and the JSON adapter lets the last
        writer win, so guarding here would make the two adapters disagree.

        The only method every write goes through - create, update, and the reserved
        unassigned project's materialize in get() - so it is where the mirror
        publishes: held across the ref transaction and the mirror write, so the two
        move together for this record.
        """
        segment = project_segment(project.name)
        content = project.model_dump_json(indent=2) + "\n"
        blob_sha = _git.hash_object(self._root, content.encode("utf-8"))
        tree_sha = _git.write_tree(self._root, {f"{segment}.json": blob_sha})
        ref = GitJSONProjectWarehouse.project_current_ref(segment)
        with self._mirror.held(project.name):
            commit_sha = self._commit_onto(ref, tree_sha, title)
            self._point_ref_at(project, ref, commit_sha, expected if expected is not None else "")
            mtime_ns = self._mirror.put(project)
            _git.record_mirror_publish(
                self._root, _git.project_mirror_ref(segment), mtime_ns, commit_sha
            )

    def _commit_onto(self, ref: str, tree_sha: str, title: str) -> str:
        parent_sha = _git.resolve_ref(self._root, ref)
        version_number = 1
        if parent_sha is not None:
            version_number = _git.read_commit_metadata(self._root, parent_sha).version_number + 1
        return _git.commit_tree(self._root, tree_sha, parent_sha, title, "", version_number)

    def _point_ref_at(
        self, project: ProjectModel, ref: str, commit_sha: str, expected: str
    ) -> None:
        try:
            _git.update_refs(self._root, [_git.RefUpdate(ref, commit_sha, expected)])
        except GitCommandError:
            self._reject_a_duplicate(project, ref, expected)
            raise

    def _reject_a_duplicate(self, project: ProjectModel, ref: str, expected: str) -> None:
        """Read the ref back rather than parse git's message. Returning means git failed
        for its own reasons, and the caller rethrows.
        """
        found = _git.resolve_ref(self._root, ref) or _git.UNBORN
        # The caller asserted the project was absent and it is now present, so another
        # writer created it. Without this the race is a 500 rather than a 409.
        if found != expected and expected == _git.UNBORN:
            log_and_raise(logger, ProjectAlreadyExistsError(project.name))

    def create(self, project: ProjectModel) -> None:
        ref = GitJSONProjectWarehouse.project_current_ref(project_segment(project.name))
        if _git.resolve_ref(self._root, ref) is not None:
            log_and_raise(logger, ProjectAlreadyExistsError(project.name))
        self._commit_project(project, title="Create project", expected=_git.UNBORN)
        logger.info("created project %r", project.name)

    def update(self, project: ProjectModel) -> None:
        # The write itself is deliberately unguarded (see _commit_project), so this
        # existence check is the only thing standing between it and recreating a
        # project a concurrent delete just removed - held in the same lock
        # _commit_project reenters, so a delete cannot land between the two.
        ref = GitJSONProjectWarehouse.project_current_ref(project_segment(project.name))
        with self._mirror.held(project.name):
            if _git.resolve_ref(self._root, ref) is None:
                log_and_raise(logger, ProjectNotFoundError(project.name))
            self._commit_project(project, title="Update project", expected=None)
        logger.info("updated project %r", project.name)

    def get(self, name: str) -> ProjectModel:
        segment = project_segment(name)
        current_sha = _git.resolve_ref(
            self._root, GitJSONProjectWarehouse.project_current_ref(segment)
        )
        if current_sha is None:
            if name == "":
                model = ProjectModel(name="")
                # Unguarded: this is a read, and two readers racing to materialize the
                # reserved project write the same body, so neither may be refused.
                self._commit_project(model, title="Materialize unassigned project", expected=None)
                logger.info("materialized the reserved unassigned project")
                return model
            log_and_raise(logger, ProjectNotFoundError(name))
        logger.debug("read project %r", name)
        return self._project_at(segment, current_sha)

    def _project_at(self, segment: str, commit_sha: str) -> ProjectModel:
        content = _git.read_blob_at_path(self._root, commit_sha, f"{segment}.json")
        return ProjectModel.model_validate_json(content)

    def delete(self, name: str) -> None:
        # See GitJSONNetworkWarehouse.delete: held across the whole of this so a
        # concurrent create/update cannot move current in between this deciding
        # what to remove and this removing it.
        with self._mirror.held(name):
            ref = GitJSONProjectWarehouse.project_current_ref(project_segment(name))
            if _git.resolve_ref(self._root, ref) is None:
                log_and_raise(logger, ProjectNotFoundError(name))
            remaining = self._networks.list(name)
            if remaining:
                log_and_raise(logger, ProjectHasNetworksError(name, len(remaining)))
            # Removed before git's refs, not after: see GitJSONNetworkWarehouse.delete
            # - a failed removal here must not leave git with no ref for a file the
            # mirror never actually lost.
            self._mirror.remove(name)
            _git.delete_refs(self._root, [ref, _git.project_mirror_ref(project_segment(name))])
        logger.info("deleted project %r", name)

    def exists(self, name: str) -> bool:
        if name == "":
            return True
        ref = GitJSONProjectWarehouse.project_current_ref(project_segment(name))
        found = _git.resolve_ref(self._root, ref) is not None
        logger.debug("exists check for project %r: %s", name, found)
        return found

    def add_network(
        self, network: NetworkModel, *, title: str, description: str = ""
    ) -> VersionInfo:
        # The project lock covers the existence check *and* the network write, because
        # neither guard sees the other otherwise: `delete()` and the reconciliation
        # both check for remaining networks under this lock, so without it a create
        # that has passed its own check can land a network after the delete has seen
        # none and removed the project - the one state add_network exists to refuse.
        # Project lock outside, network lock inside, the order `_paths` documents.
        with self._mirror.held(network.project_name):
            return add_network_to(
                self.exists,
                self._networks,
                network,
                title=title,
                description=description,
                log=logger,
            )

    def list_networks(self, project: str | ProjectModel) -> list[NetworkKey]:
        name = require_existing_project(self.exists, project, log=logger)
        keys = self._networks.list(name)
        logger.debug("listed networks for project %r: %d found", name, len(keys))
        return keys

    def list_network_records(self, project: str | ProjectModel) -> list[NetworkRecord]:
        name = require_existing_project(self.exists, project, log=logger)
        records = self._networks.list_records(name)
        logger.debug("listed network records for project %r: %d found", name, len(records))
        return records

    def list(self) -> list[ProjectModel]:
        refs = _git.list_refs(self._root, GitJSONProjectWarehouse.projects_ref())
        projects = []
        for ref, sha in refs:
            if not ref.endswith("/current"):
                continue
            projects.append(self._project_at(ref.split("/")[-2], sha))
        sorted_projects = sorted(projects, key=lambda project: project.name)
        logger.debug("listed projects: %d found", len(sorted_projects))
        return sorted_projects
