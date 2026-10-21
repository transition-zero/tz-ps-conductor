from __future__ import annotations

from tz_ps_datawarehouse.adapters.outbound.git_document_store import _project_gate
from tz_ps_datawarehouse.adapters.outbound.git_document_store.git_json_project_warehouse import (
    GitJsonProjectWarehouse,
)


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

    def test_the_adapter_still_answers_the_same_names(self) -> None:
        assert GitJsonProjectWarehouse.build_projects_ref() == _project_gate.build_projects_ref()
        assert GitJsonProjectWarehouse.build_project_current_ref("abc") == (
            _project_gate.build_project_current_ref("abc")
        )
