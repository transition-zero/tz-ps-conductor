# tz_ps_models

Rules that only a change inside this package can break. `backend/CLAUDE.md` holds the
domain model rules other packages can break.

- **A Line whose `type` names a deleted LineType is a cascade dependent even when the
  catalogue holds that name;** otherwise the Line would silently take the catalogue's
  values. `references.list_dependents` ignores the catalogue on purpose.
