# PyPSA example data

The notebooks in `docs/examples/pypsa/` read these files instead of downloading them, so
they run offline. Each file stands in for a file that one of PyPSA's example notebooks at
v1.4.0 downloads. The script in `backend/ci_scripts/` that names each group writes it.
`REUSE.toml` at the repository root records, in machine-readable form, the licence of
each file in the first table below.

## Licence

| Files | Source | Creator | Licence | What we changed |
|---|---|---|---|---|
| `ac_dc_meshed.nc`, `model_energy.nc`, `storage_hvdc.nc` | PyPSA's [`examples/networks/`](https://github.com/PyPSA/PyPSA/tree/v1.4.0/examples/networks) at v1.4.0, through `pypsa.examples` (`build_pypsa_example_networks.py`) | PyPSA Contributors | [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/) | Nothing |
| `scigrid_de.nc` | The same | PyPSA Contributors; the grid is from SciGRID (DLR Institute for Networked Energy Systems), which is based on OpenStreetMap | [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/) and [ODbL-1.0](https://opendatacommons.org/licenses/odbl/1-0/). © OpenStreetMap contributors | Cut to its first snapshot |
| `three_node_cem/p_set.csv` | `australia-example-p_set.csv`, which PyPSA's `3-node-cem.ipynb` downloads (`build_three_node_cem_fixture.py`) | Australian Energy Market Operator (AEMO), 2011 demand | [AEMO's copyright permissions](https://www.aemo.com.au/privacy-and-legal-notices/copyright-permissions): any use with attribution | Every third hour of the first 90 days |

The files below are ours, under the repository's Apache-2.0 licence. We have no licence to
redistribute the files PyPSA's notebooks download for them, so each script writes values
of its own in the same shape, from `backend/ci_scripts/synthetic_inputs.py`. They come
from no data set, and an example's answers differ from upstream's.

| Files | Stands in for |
|---|---|
| `capacity_expansion_planning_single_node/costs_2030.csv`, `islanded_methanol_production/costs_2030.csv` | `outputs/costs_2030.csv` from PyPSA/technology-data |
| `capacity_expansion_planning_single_node/time_series.csv` | The load and capacity factors that PyPSA's `capacity-expansion-planning-single-node.ipynb` downloads |
| `islanded_methanol_production/time_series.csv` | The capacity factors that PyPSA's `islanded-methanol-production.ipynb` downloads |
| `sector_coupling_single_node/` | The base network, the series and the temperature that PyPSA's `sector-coupling-single-node.ipynb` downloads |
| `stochastic_optimization/time_series.csv` | The capacity factors that PyPSA's `stochastic-optimization.ipynb` downloads |
| `three_node_cem/p_max_pu.csv` | The capacity factors that PyPSA's `3-node-cem.ipynb` downloads |
