# tz_ps_solver_support

- **`read_wide_frames` reshapes one `fetchnumpy` array, never a DuckDB `PIVOT`,** which
  cannot spill.
