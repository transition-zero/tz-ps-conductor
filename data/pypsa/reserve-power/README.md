# reserve-power — extracted component CSVs

Source notebook: `reserve-power.ipynb`.
Columns are the full PyPSA input-field list per component type; blank cells mean
unset (the importer / PyPSA applies the default). Series attributes are sibling
`<type>-<attr>.csv` files indexed by snapshot.

The notebook builds 2 networks; each has its own subfolder, named after the notebook variable that held it.

## `n_basic/` — “Unnamed Network”

- buses.csv (1 row)
- carriers.csv (1 row)
- generators.csv (4 rows)
- loads.csv (1 row)
- loads-p_set.csv (series, 1 component)
- snapshots.csv (48 snapshots)

## `n_reserve/` — “Unnamed Network”

- buses.csv (1 row)
- buses-p.csv (series, 1 component)
- buses-v_ang.csv (series, 1 component)
- buses-marginal_price.csv (series, 1 component)
- carriers.csv (1 row)
- generators.csv (4 rows)
- generators-p.csv (series, 4 components)
- generators-p_reserve.csv (series, 4 components)
- loads.csv (1 row)
- loads-p_set.csv (series, 1 component)
- loads-p.csv (series, 1 component)
- snapshots.csv (48 snapshots)

