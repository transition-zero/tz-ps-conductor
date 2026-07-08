# example-3 — extracted component CSVs

Source notebook: `example-3.ipynb`.
Columns are the full PyPSA input-field list per component type; blank cells mean
unset (the importer / PyPSA applies the default). Series attributes are sibling
`<type>-<attr>.csv` files indexed by snapshot.

## Files

- buses.csv (1 row)
- carriers.csv (4 rows)
- generators.csv (2 rows)
- generators-p_max_pu.csv (series, 1 component)
- loads.csv (1 row)
- storage-units.csv (1 row)
- snapshots.csv (8760 snapshots)