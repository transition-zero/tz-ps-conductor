# Limits as bounds and sparse Kirchhoff rows

Two PyPSA solve options that lower the memory a solve takes. Both are off unless a run
chooses them, and both apply to HiGHS only. Issue #1258 found the cause. The evidence is
in the report "Fix Rows as Bounds" (https://claude.ai/artifact/XACFGRHrDvf9KcVYfufwLK).
The report covers 49 PyPSA example notebooks, PyPSA-GB, the PyPSA-Eur tutorials and the
2019 GB zonal network.

## The options

| Option | What it changes | What it changes in the results |
| --- | --- | --- |
| `limits_as_bounds` | PyPSA writes the dispatch limits of each fixed-capacity component as constraint rows named `<C>-fix-<attr>-lower` and `-upper`. This option writes them as bounds on the variable. | The objective does not change. Where several solutions cost the same, HiGHS can return another one. |
| `sparse_kirchhoff` | PyPSA writes each Kirchhoff voltage law row as `flow @ C` over the dense cycle matrix, so each row holds a term for every branch. This option writes each row from its own cycle's branches. | None: the rows are the same. |

## Decisions (owner, 2026-10-31)

1. **Two options, not one.** `sparse_kirchhoff` changes no result, so it is on by default
   (owner, 2026-11-02): a HiGHS run that leaves it out builds the sparse rows, and only
   `false` builds PyPSA's own. `limits_as_bounds` stays a choice, off by default.
2. **The names** are `limits_as_bounds` and `sparse_kirchhoff`.
3. **`sparse_kirchhoff` replaces a PyPSA function.** PyPSA 1.4 has no setting for it, and
   the saving is gone once the dense rows exist. So `_sparse_kirchhoff` replaces the name
   `define_kirchhoff_voltage_constraints` in `pypsa.optimization.optimize` when it is
   imported. The replacement builds the PyPSA way unless the `SPARSE_KIRCHHOFF` context
   variable is set, and `_optimize` sets it for one call only. An upstream fix in PyPSA,
   or a sparse `@` in linopy, would remove the replacement.
4. **HiGHS only.** Both options have `applies_when` set to `solver=highs`, because only
   HiGHS was tested.
5. **`assign_all_duals` is allowed with `limits_as_bounds`.** The duals of the limit rows
   are lost, so the `mu_lower` and `mu_upper` of fixed components are missing. The
   option's description says so.
6. **The memory warning is left out only with `limits_as_bounds`** (owner, 2026-11-02).
   The estimate is fitted to PyPSA's own build, so it overstates both options' peaks. With
   `sparse_kirchhoff` on by default, leaving it out for that option too would leave out
   every HiGHS run's warning; it overstates only a meshed AC network's peak. An estimate of
   the sparse build is a follow-up.

## Rules the code keeps

### `limits_as_bounds` (`_limits_as_bounds.update_limits_as_bounds`)

- **It runs last.** It runs at the end of the run's `extra_functionality`, after the custom
  constraints, which is just before the solve. If it runs earlier, PyPSA's
  security-constrained solve silently loses its contingency rows: it builds them from
  `Line-fix-s-*` and skips them when those rows are missing. In the report, a conversion at
  the end of `create_model` lowered the `scigrid-sclopf` objective by 22%.
- **It moves a row only when the row holds one term, with a coefficient of 1, on the
  variable `<C>-<attr>`.** Rows with losses and maintenance rows have two terms, so they
  stay rows. A custom constraint is named `Composer-<name>`, and no variable has that name,
  so a custom constraint never moves.
- **It tightens the variable's bounds and does not replace them.** A masked row is NaN, and
  a NaN bound leaves the variable's own bound.
- **A crossed bound stays a row.** linopy refuses a lower bound above the upper bound, and
  HiGHS must still report the model infeasible.
- **A quadratic objective is left unchanged.** HiGHS solves a QP with its active-set
  method, and that method is sensitive to the start point. On the `demand-elasticity`
  notebook, the conversion made the run 60% slower, and the result was the same in every
  repeat. No HiGHS setting changed that: not `solver`, `random_seed` or
  `qp_allow_hot_start`.
- **It writes one Composer log line:** the number of rows moved and the number kept, or
  the reason it left the model unchanged.

### `sparse_kirchhoff` (`_sparse_kirchhoff.add_kirchhoff_voltage_constraints`)

- **The rows are PyPSA's rows.** Each row has the same variables, coefficients and right
  side as PyPSA's, including the constant from a fixed transformer phase shift.
  `test_the_sparse_build_writes_the_kirchhoff_rows_pypsa_writes` compares the two builds
  row by row. It is the guard on a PyPSA upgrade, because the build reads PyPSA's internal
  parts: `cycle_matrix`, `optimize._window`, `_optimised_phase_shifts` and `_multi_invest`.
- **Some models use PyPSA's build:** a model with investment periods, or with an optimised
  phase shift.

## Evidence

| Network | Without the options | `sparse_kirchhoff` | `limits_as_bounds` | Both |
| --- | --- | --- | --- | --- |
| GB zonal 2019, 2,190 h | 13.2 GiB | (no KVL) | 3.8 GiB | 3.8 GiB |
| GB zonal 2019, full year | over 24 GiB | (no KVL) | 14.3 GiB | 14.3 GiB |
| PyPSA-GB ETYS, 168 h | over 26 GiB | 4.8 GiB | 25.7 GiB | 2.4 GiB |
| PyPSA-GB EE50, 744 h | 21.9 GiB | not run | 10.1 GiB | not run |

All figures are peak memory on the direct HiGHS route. The objectives are equal to within
1e-12 relative. For an LP, the solve time changed by about ±10% in repeated timings.

## Not in this change

- An infeasibility report from HiGHS (`Highs.getIis`), which names variable bounds as well
  as rows.
- The upstream PyPSA change for the sparse rows.
