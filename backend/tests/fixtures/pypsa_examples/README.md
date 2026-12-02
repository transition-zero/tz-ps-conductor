# PyPSA example data

The notebooks in `docs/examples/pypsa/` read these files instead of downloading them, so
they run offline. Each file is a copy, often cut down, of a file that one of PyPSA's
example notebooks at v1.4.0 downloads. The script in `backend/ci_scripts/` that names each
group rebuilds it. `REUSE.toml` at the repository root records, in machine-readable form, the
licence of each file in the first table below. The files in the second table have no
entry there until #2832 settles their licence.

## Licence

| Files | Source | Creator | Licence | What we changed |
|---|---|---|---|---|
| `ac_dc_meshed.nc`, `model_energy.nc`, `storage_hvdc.nc` | PyPSA's [`examples/networks/`](https://github.com/PyPSA/PyPSA/tree/v1.4.0/examples/networks) at v1.4.0, through `pypsa.examples` (`build_pypsa_example_networks.py`) | PyPSA Contributors | [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/) | Nothing |
| `scigrid_de.nc` | The same | PyPSA Contributors; the grid is from SciGRID (DLR Institute for Networked Energy Systems), which is based on OpenStreetMap | [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/) and [ODbL-1.0](https://opendatacommons.org/licenses/odbl/1-0/). © OpenStreetMap contributors | Cut to its first snapshot |
| `three_node_cem/p_set.csv` | `australia-example-p_set.csv`, which PyPSA's `3-node-cem.ipynb` downloads (`build_three_node_cem_fixture.py`) | Australian Energy Market Operator (AEMO), 2011 demand | [AEMO's copyright permissions](https://www.aemo.com.au/privacy-and-legal-notices/copyright-permissions): any use with attribution | Every third hour of the first 90 days |
| `sector_coupling_single_node/temperature.csv` | `ninja_weather_country_DE_merra-2_population_weighted.csv`, which PyPSA's `sector-coupling-single-node.ipynb` downloads (`build_sector_coupling_single_node_fixture.py`) | [Renewables.ninja](https://www.renewables.ninja) | [CC-BY-NC-4.0](https://creativecommons.org/licenses/by-nc/4.0/): **non-commercial use only** | Only the 2015 temperature, every fourth hour, to match the network's snapshots |

These files have no licence we could find. #2832 tracks them:

| Files | Source | What we changed |
|---|---|---|
| `capacity_expansion_planning_single_node/costs_2030.csv`, `islanded_methanol_production/costs_2030.csv` | `outputs/costs_2030.csv` from [PyPSA/technology-data](https://github.com/PyPSA/technology-data), branch `master` | Only the technologies and columns each example uses |
| `capacity_expansion_planning_single_node/time_series.csv` | A TU Berlin share that PyPSA's `capacity-expansion-planning-single-node.ipynb` downloads | Every third hour |
| `islanded_methanol_production/time_series.csv` | [model.energy](https://model.energy), which PyPSA's `islanded-methanol-production.ipynb` downloads | Every fourth hour |
| `sector_coupling_single_node/network_cem.nc` and the other CSV files in that folder | TU Berlin shares that PyPSA's `sector-coupling-single-node.ipynb` downloads | The network drops the results of an earlier solve. The series are rounded, and the DSM profile keeps only the hours the example's shift reaches. |
| `stochastic_optimization/time_series.csv` | A TU Berlin share that PyPSA's `stochastic-optimization.ipynb` downloads | The `solar` and `onwind` series, every third hour |
| `three_node_cem/p_max_pu.csv` | A TU Berlin share that PyPSA's `3-node-cem.ipynb` downloads; the notebook names model.energy as the source | Every third hour of the first 90 days |
