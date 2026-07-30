"""Tests for migrate_if_needed(): importing an existing JSON-warehouse
directory into git the first time a GIT-configured warehouse is pointed
at it.
"""

from __future__ import annotations

import json
from pathlib import Path

from tz_ps_datawarehouse.adapters.outbound import _git, _migration


def _write_wrapped_network(
    root: Path, project: str, name: str, *, title: str, description: str = ""
) -> None:
    path = root / "networks" / project / f"{name}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "version": {
            "version_id": "old-id",
            "version_number": 3,
            "title": title,
            "description": description,
            "created_at": "2024-05-01T12:00:00+00:00",
            "parent_version_id": None,
        },
        "network": {"name": name, "project_name": project, "framework_name": "pypsa"},
    }
    path.write_text(json.dumps(payload), encoding="utf-8")


def _write_bare_project(root: Path, name: str) -> None:
    path = root / "projects" / f"{name}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"name": name, "description": ""}), encoding="utf-8")


class TestMigrateIfNeeded:
    def test_does_nothing_for_an_empty_new_repo(self, tmp_path: Path) -> None:
        _git.ensure_repo(tmp_path)
        _migration.migrate_if_needed(tmp_path)
        assert _git.list_refs(tmp_path, "refs/tz-ps-warehouse/") == []

    def test_imports_an_existing_network_using_its_embedded_version_info(
        self, tmp_path: Path
    ) -> None:
        _write_wrapped_network(tmp_path, "acme", "baseline", title="v3", description="third")
        _git.ensure_repo(tmp_path)

        _migration.migrate_if_needed(tmp_path)

        current_sha = _git.resolve_ref(tmp_path, _git.network_current_ref("acme", "baseline"))
        assert current_sha is not None
        meta = _git.read_commit_metadata(tmp_path, current_sha)
        assert meta.title == "v3"
        assert meta.description == "third"
        assert meta.version_number == 3
        assert meta.parent_sha is None
        assert meta.created_at.isoformat() == "2024-05-01T12:00:00+00:00"

    def test_rewrites_the_network_file_to_the_bare_format(self, tmp_path: Path) -> None:
        _write_wrapped_network(tmp_path, "acme", "baseline", title="v1")
        _git.ensure_repo(tmp_path)

        _migration.migrate_if_needed(tmp_path)

        rewritten = json.loads((tmp_path / "networks" / "acme" / "baseline.json").read_text())
        assert rewritten == {"name": "baseline", "project_name": "acme", "framework_name": "pypsa"}

    def test_imports_an_existing_project_with_a_generic_message(self, tmp_path: Path) -> None:
        _write_bare_project(tmp_path, "acme")
        _git.ensure_repo(tmp_path)

        _migration.migrate_if_needed(tmp_path)

        current_sha = _git.resolve_ref(tmp_path, _git.project_current_ref("acme"))
        assert current_sha is not None
        assert _git.read_blob_at_path(tmp_path, current_sha, "acme.json") == json.dumps(
            {"name": "acme", "description": ""}
        ).encode("utf-8")

    def test_is_a_no_op_when_version_refs_already_exist(self, tmp_path: Path) -> None:
        _git.ensure_repo(tmp_path)
        identity = _git.resolve_commit_identity(tmp_path)
        blob_sha = _git.hash_object(tmp_path, b"{}")
        tree_sha = _git.write_single_entry_tree(tmp_path, "x.json", blob_sha)
        commit_sha = _git.commit_tree(tmp_path, tree_sha, None, "v1", "", 1, identity)
        _git.update_ref(tmp_path, _git.network_current_ref("acme", "x"), commit_sha)
        _write_wrapped_network(tmp_path, "other", "unrelated", title="should not import")

        _migration.migrate_if_needed(tmp_path)

        assert _git.resolve_ref(tmp_path, _git.network_current_ref("other", "unrelated")) is None
