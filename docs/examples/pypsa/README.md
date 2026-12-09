# PyPSA examples

These notebooks port PyPSA's own example notebooks to Conductor. `COVERAGE.md` says what
they show and how to run them.

## Licence

Each notebook is adapted from a notebook in PyPSA's
[`docs/examples`](https://github.com/PyPSA/PyPSA/tree/v1.4.0/docs/examples) at v1.4.0, by
PyPSA Contributors, under [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/).
`example-3/` is adapted from
[`docs/examples/example-3.ipynb`](https://github.com/PyPSA/PyPSA/blob/v1.2.4/docs/examples/example-3.ipynb)
at v1.2.4. The first cell of each notebook links the notebook it is adapted from.

What we changed: each notebook builds or reads the example's model through
`tz_ps_conductor`, solves it, and compares the answer with PyPSA's. It reads its data from
committed files instead of downloading them. `backend/tests/fixtures/pypsa_examples/README.md`
lists those files and their licences.

`COVERAGE.md` and this file are ours, under the repository's Apache-2.0 licence.
