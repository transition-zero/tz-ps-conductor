# tz_ps_solver_sienna

Rules that only a change inside this package can break. The protocol with the runtime is in
`docs/specs/2026-10-20-sienna-framework-design.md`.

- **Never raise `TransientSolveError` for a runtime failure.** The runner retries a
  transient error in the process, and the design has none for Sienna: after a crash, DBOS
  solves the run again at the next start.
