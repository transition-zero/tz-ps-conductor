"""Git-backed ProjectWarehouse adapter: one git repository per warehouse
root (shared with a GitJSONNetworkWarehouse passed in at construction),
one ref per project (refs/tz-ps-warehouse/projects/<name>/current).

Projects have no version-history Protocol surface (matching the JSON
adapter), but every write is still committed for an audit trail. Git is
the sole source of truth for content; the on-disk mirror is the
JsonProjectWarehouse record, at the path that adapter would use, written
after each successful commit and never read back.
"""

from __future__ import annotations

import logging
from pathlib import Path

from tz_ps_models import NetworkKey, NetworkModel, NetworkRecord, ProjectModel, VersionInfo

from tz_ps_datawarehouse._logging import log_and_raise
from tz_ps_datawarehouse.adapters.outbound import _git
from tz_ps_datawarehouse.adapters.outbound._paths import (
    atomic_write,
    project_name,
    project_segment,
)
from tz_ps_datawarehouse.adapters.outbound.git_json_network_warehouse import (
    GitJSONNetworkWarehouse,
)
from tz_ps_datawarehouse.errors import (
    GitCommandError,
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    UnknownProjectError,
)
from tz_ps_datawarehouse.warehouse import ProjectWarehouse

logger = logging.getLogger(__name__)


class GitJSONProjectWarehouse(ProjectWarehouse):
    def __init__(self, root: Path, networks: GitJSONNetworkWarehouse) -> None:
        _git.assert_git_installed()
        _git.ensure_repo(root)
        self._root = root
        self._mirror_root = root / "projects"
        self._networks = networks

    @classmethod
    def projects_ref(cls) -> str:
        return f"{_git.REF_ROOT}/projects/"

    @classmethod
    def project_current_ref(cls, name_segment: str) -> str:
        return f"{cls.projects_ref()}/{name_segment}/current"

    def _mirror_path_for(self, name: str) -> Path:
        return self._mirror_root / f"{project_segment(name)}.json"

    def _commit_project(self, project: ProjectModel, *, title: str, expected: str | None) -> None:
        """``expected`` is the sha the ref must still hold, or None to write unguarded.

        A create passes ``_git.UNBORN`` so a second creator is refused rather than
        silently overwriting the first. An update passes None: ProjectWarehouse.update
        writes in place and documents no conflict, and the JSON adapter lets the last
        writer win, so guarding here would make the two adapters disagree.
        """
        segment = project_segment(project.name)
        content = project.model_dump_json(indent=2) + "\n"
        tree_sha = _git.write_text(self._root, f"{segment}.json", content)
        ref = GitJSONProjectWarehouse.project_current_ref(segment)
        commit_sha = self._commit_onto(ref, tree_sha, title)
        if expected is None:
            _git.update_ref(self._root, ref, commit_sha)
        else:
            self._point_ref_at(project, ref, commit_sha, expected)
        atomic_write(self._mirror_path_for(project.name), content)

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
        ref = GitJSONProjectWarehouse.project_current_ref(project_segment(project.name))
        if _git.resolve_ref(self._root, ref) is None:
            log_and_raise(logger, UnknownProjectError(project.name))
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
            log_and_raise(logger, UnknownProjectError(name))
        content = _git.read_blob_at_path(self._root, current_sha, f"{segment}.json")
        logger.debug("read project %r", name)
        return ProjectModel.model_validate_json(content)

    def delete(self, name: str) -> None:
        ref = GitJSONProjectWarehouse.project_current_ref(project_segment(name))
        if _git.resolve_ref(self._root, ref) is None:
            log_and_raise(logger, UnknownProjectError(name))
        remaining = self._networks.list(name)
        if remaining:
            log_and_raise(logger, ProjectHasNetworksError(name, len(remaining)))
        _git.delete_ref(self._root, ref)
        self._mirror_path_for(name).unlink(missing_ok=True)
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
        if not self.exists(network.project_name):
            log_and_raise(logger, UnknownProjectError(network.project_name))
        return self._networks._insert(network, title=title, description=description)

    def list_networks(self, project: str | ProjectModel) -> list[NetworkKey]:
        name = self._require_existing(project)
        keys = self._networks.list(name)
        logger.debug("listed networks for project %r: %d found", name, len(keys))
        return keys

    def list_network_records(self, project: str | ProjectModel) -> list[NetworkRecord]:
        name = self._require_existing(project)
        records = self._networks.list_records(name)
        logger.debug("listed network records for project %r: %d found", name, len(records))
        return records

    def _require_existing(self, project: str | ProjectModel) -> str:
        name = project_name(project)
        if not self.exists(name):
            log_and_raise(logger, UnknownProjectError(name))
        return name

    def list(self) -> list[ProjectModel]:
        refs = _git.list_refs(self._root, GitJSONProjectWarehouse.projects_ref())
        projects = []
        for ref, sha in refs:
            if not ref.endswith("/current"):
                continue
            segment = ref.split("/")[-2]
            content = _git.read_blob_at_path(self._root, sha, f"{segment}.json")
            projects.append(ProjectModel.model_validate_json(content))
        sorted_projects = sorted(projects, key=lambda project: project.name)
        logger.debug("listed projects: %d found", len(sorted_projects))
        return sorted_projects
