# stochastic-optimization — extracted component CSVs

Source notebook: `stochastic-optimization.ipynb`.
Columns are the full PyPSA input-field list per component type; blank cells mean
unset (the importer / PyPSA applies the default). Series attributes are sibling
`<type>-<attr>.csv` files indexed by snapshot.

The notebook builds 4 networks; each has its own subfolder, named after the notebook variable that held it.

## `n/` — “Unnamed Network”

- buses.csv (1 row)
- generators.csv (4 rows)
- generators-p_max_pu.csv (series, 2 components)
- loads.csv (1 row)
- snapshots.csv (2920 snapshots)

## `n_stoch/` — “Unnamed Network”

- buses.csv (3 rows)
- generators.csv (12 rows)
- generators-p_max_pu.csv (series, 6 components)
- loads.csv (3 rows)
- line-types.csv (177 rows)
- transformer-types.csv (42 rows)
- snapshots.csv (2920 snapshots)

## `n_eev/` — “Unnamed Network”

- buses.csv (1 row)
- generators.csv (4 rows)
- generators-p_max_pu.csv (series, 2 components)
- loads.csv (1 row)
- snapshots.csv (2920 snapshots)

## `n_eval/` — “Unnamed Network”

- buses.csv (1 row)
- generators.csv (4 rows)
- generators-p_max_pu.csv (series, 2 components)
- loads.csv (1 row)
- snapshots.csv (2920 snapshots)

