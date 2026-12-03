# Calliope fixtures

`backend/ci_scripts/build_calliope_fixtures.py` writes every file here. `REUSE.toml` at
the repository root records the licence of `national_scale.nc` and `urban_scale.nc` in
machine-readable form.

## Licence

- `national_scale.nc` and `urban_scale.nc` are Calliope v0.7.0's `national_scale` and
  `urban_scale` example models, by the Calliope contributors, under Apache-2.0. Each holds
  series of our own in place of third-party series: national_scale's CSP and demand
  series, and urban_scale's PV series. The script writes each model with `to_netcdf()`,
  without solving it.
- `national_scale_time_varying_params.csv` holds national_scale's series in the shape of
  the example's `data_tables/time_varying_params.csv`, so a test can load the example's
  `model.yaml` with them.
- The other files are built in code by the script.

Everything but the two example models is ours, under the repository's Apache-2.0 licence.
