import json
import os
from pathlib import Path

import pytest

from tests.acceptance.dsl.root import Dsl
from tests.acceptance.support.server import ConductorServer, build_server_client

OUTPUT_VARIABLE = "ACCEPTANCE_PROBE_OUTPUT"
# A route of its own for each scenario, so a server whose coverage data is lost shows as
# a route the combined report never saw.
_ROUTE_BY_SCENARIO = {"first": "projects", "second": "frameworks"}


@pytest.mark.parametrize("scenario", list(_ROUTE_BY_SCENARIO))
def test_probe(scenario: str, dsl: Dsl, conductor_server: ConductorServer) -> None:
    with build_server_client(conductor_server.url) as client:
        response = client.get(f"api/{_ROUTE_BY_SCENARIO[scenario]}")
    response.raise_for_status()
    record = {
        "pid": conductor_server.pid,
        "warehouse_kind": conductor_server.storage["warehouse_kind"],
        "alias": dsl.alias("acme"),
        "alias_again": dsl.alias("acme"),
    }
    output = Path(os.environ[OUTPUT_VARIABLE]) / f"{scenario}.json"
    output.write_text(json.dumps(record), encoding="utf-8")
