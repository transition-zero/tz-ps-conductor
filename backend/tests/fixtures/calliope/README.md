# Calliope fixtures

`backend/ci_scripts/build_calliope_fixtures.py` writes every file here. `REUSE.toml` at
the repository root records the licence of `urban_scale.nc` in machine-readable form.
`national_scale.nc` has no entry there until #2832 settles the rights to two of its
series.

## Licence

- `urban_scale.nc` is Calliope v0.7.0's `urban_scale` example model, by the Calliope
  contributors, under Apache-2.0. Its PV series comes from the example's
  `data_tables/pv_resource.csv`, which is [Renewables.ninja](https://www.renewables.ninja)
  data under [CC-BY-NC-4.0](https://creativecommons.org/licenses/by-nc/4.0/): **that series
  is for non-commercial use only**.
- `national_scale.nc` is Calliope v0.7.0's `national_scale` example model, by the Calliope
  contributors, under Apache-2.0. Calliope's data file states that its CSP series is based
  on HelioClim data and its demand series on IIASA GAINS data. We found no licence for
  either series; #2832 tracks them.
- The other files are built in code by the script, and are ours, under the repository's
  Apache-2.0 licence.

We changed nothing in either example model. The script writes each one with
`to_netcdf()`, without solving it.
