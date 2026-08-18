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
from tz_ps_datawarehouse.adapters.outbound._migration import migrate_if_needed
from tz_ps_datawarehouse.adapters.outbound._paths import (
    atomic_write,
    project_name,
    project_segment,
)
from tz_ps_datawarehouse.adapters.outbound.git_json_network_warehouse import (
    GitJSONNetworkWarehouse,
)
from tz_ps_datawarehouse.errors import (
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
        migrate_if_needed(root)

    def _mirror_path_for(self, name: str) -> Path:
        return self._mirror_root / f"{project_segment(name)}.json"

    def _commit_project(self, project: ProjectModel, *, title: str) -> None:
        segment = project_segment(project.name)
        content = project.model_dump_json(indent=2) + "\n"
        blob_sha = _git.hash_object(self._root, content.encode("utf-8"))
        tree_sha = _git.write_single_entry_tree(self._root, f"{segment}.json", blob_sha)
        ref = _git.project_current_ref(segment)
        parent_sha = _git.resolve_ref(self._root, ref)
        version_number = 1
        if parent_sha is not None:
            version_number = _git.read_commit_metadata(self._root, parent_sha).version_number + 1
        identity = _git.resolve_commit_identity(self._root)
        commit_sha = _git.commit_tree(
            self._root, tree_sha, parent_sha, title, "", version_number, identity
        )
        # Guarded on what the ref held when parent_sha was read, so a project another
        # writer changed in between fails rather than losing that writer's commit.
        _git.update_refs(self._root, [_git.RefUpdate(ref, commit_sha, parent_sha or _git.UNBORN)])
        atomic_write(self._mirror_path_for(project.name), content)

    def create(self, project: ProjectModel) -> None:
        ref = _git.project_current_ref(project_segment(project.name))
        if _git.resolve_ref(self._root, ref) is not None:
            log_and_raise(logger, ProjectAlreadyExistsError(project.name))
        self._commit_project(project, title="Create project")
        logger.info("created project %r", project.name)

    def update(self, project: ProjectModel) -> None:
        ref = _git.project_current_ref(project_segment(project.name))
        if _git.resolve_ref(self._root, ref) is None:
            log_and_raise(logger, UnknownProjectError(project.name))
        self._commit_project(project, title="Update project")
        logger.info("updated project %r", project.name)

    def get(self, name: str) -> ProjectModel:
        segment = project_segment(name)
        current_sha = _git.resolve_ref(self._root, _git.project_current_ref(segment))
        if current_sha is None:
            if name == "":
                model = ProjectModel(name="")
                self._commit_project(model, title="Materialize unassigned project")
                logger.info("materialized the reserved unassigned project")
                return model
            log_and_raise(logger, UnknownProjectError(name))
        content = _git.read_blob_at_path(self._root, current_sha, f"{segment}.json")
        logger.debug("read project %r", name)
        return ProjectModel.model_validate_json(content)

    def delete(self, name: str) -> None:
        segment = project_segment(name)
        ref = _git.project_current_ref(segment)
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
        segment = project_segment(name)
        found = _git.resolve_ref(self._root, _git.project_current_ref(segment)) is not None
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
        refs = _git.list_refs(self._root, _git.project_ref_glob_prefix())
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
