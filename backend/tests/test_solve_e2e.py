"""Phase 6: the zero-DI solve path, end to end.

No injection: importing tz_ps_pypsa registers the real LocalPyPSASolver, and
solve() resolves it by framework, runs it, and lets the result be read back
through the handle by id. This proves the whole seam wires up with no work from
the caller.

The PyPSA runtime is not a dependency in this project (convert+optimize is a
tracked follow-up), so the honest end state here is a terminal *failed* job with
a clear "not provisioned" reason — which is exactly what the seam should surface.
When the runtime and converter land, only the solver's outcome changes; this
wiring does not.
"""

from __future__ import annotations

import importlib.util

import pytest
import tz_ps_pypsa
from tz_ps_runner import FailureReason

from tz_ps_composer.network import Network


def _example_network() -> Network:
    n = Network(framework=tz_ps_pypsa.FRAMEWORK_NAME, name="example-1")
    n.add("buses", "zone_1")
    n.add("buses", "zone_2")
    n.add("loads", "load_1", bus="zone_1", p_set=500)
    n.add("generators", "gen_1", bus="zone_1", p_nom=2000, marginal_cost=10)
    n.add("lines", "line_1", bus0="zone_1", bus1="zone_2", x=0.01, s_nom=400)
    return n


@pytest.mark.skipif(
    importlib.util.find_spec("pypsa") is not None,
    reason="pypsa runtime present: convert+optimize path is the tracked gap, not this seam",
)
def test_zero_di_solve_flows_through_to_a_terminal_outcome() -> None:
    handle = _example_network().solve()

    # The registry resolved the real solver and the job ran through to a
    # terminal state, read back purely by id through the handle.
    outcome = handle.outcome()
    assert outcome is not None
    assert outcome.is_success is False
    assert outcome.failure_reason is FailureReason.SOLVER_NOT_PROVISIONED

    # Results are addressed by id: there are none for a failed job.
    with pytest.raises(ValueError):
        handle.result()
