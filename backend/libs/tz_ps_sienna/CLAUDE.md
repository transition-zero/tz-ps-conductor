# tz_ps_sienna

Rules that only a change inside this package can break. The design is
`docs/specs/2026-10-20-sienna-framework-design.md`.

- **A reference whose targets include a modelled type holds that component's name,** as
  every Composer reference does, and the import turns each Sienna id into a name. One
  that names an id the document does not model holds `id-<the id>` and imports, for
  `validate()` to report. A reference whose target is `any` keeps the Sienna id the
  document gives, because no modelled component may answer it.
