# tz_ps_pypsa

Rules that only a change inside this package can break. `backend/CLAUDE.md` holds the
registry and import rules other packages can break.

- **A new registry `type` or `status` token gets its own `FieldType` or `Status`
  member, never mapped onto an existing one.** Where two tokens mean the same thing,
  `SERIES_CAPABLE_TYPES` in `registry/vocabulary.py` says so once.
- **A PyPSA import strips the whitespace at the start or end of a component name**
  (owner, 2026-10-21; `component_names`), renaming every reference to it. When two names
  of one type match once stripped, the name already clean is kept, else the first in the
  file, and the others are left out. A name inside a custom constraint's expression is
  not changed.
