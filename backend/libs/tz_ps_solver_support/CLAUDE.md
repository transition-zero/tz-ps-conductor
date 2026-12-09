# tz_ps_solver_support

- **`read_wide_frames` scatters parts of a frame into one array, never a DuckDB `PIVOT`,**
  which cannot spill.
- **Do not check a frame's grid with a `count(DISTINCT ...)` over the pairs of component
  name and timestep index.** It holds a row for each value and does not spill, so a frame
  larger than the memory limit fails however sound its numbers are. The empty slot a part
  read leaves answers the same question.
