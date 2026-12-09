# tz_ps_solver_support

- **`read_wide_frames` scatters the batches of one statement into a flat array, never a
  DuckDB `PIVOT`,** which cannot spill.
