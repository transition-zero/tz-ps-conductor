from __future__ import annotations

from tz_ps_datawarehouse.adapters.outbound.git_document_store import _project_gate


class TestRefNames:
    def test_ref_names_are_unchanged_by_the_move(self) -> None:
        # Pinned as literals, not against the adapter: both now delegate here, so
        # comparing them would pass even if the format changed and orphaned every
        # ref in an existing warehouse.
        assert _project_gate.build_projects_ref() == "refs/tz-ps-warehouse/projects/"
        assert (
            _project_gate.build_project_current_ref("abc")
            == "refs/tz-ps-warehouse/projects/abc/current"
        )
