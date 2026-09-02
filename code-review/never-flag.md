# Never flag

A reviewer must not raise a comment that falls under a rule below.

Each rule comes from a comment the reader rejected on an earlier pull request.
`/review-fix-cycle` adds a rule here only after the reader approves the wording.
Edit a rule, or delete one, by hand at any time.

A rule here speaks to a reviewer. It does not say the code may do the thing. It
says a comment about the thing is not wanted.

## NEVER-001 — persistence-migration-or-back-compat
since: 2026-08-28
category: persistence-migration-or-back-compat
scope: repo
from: PR 191 (r2-08)
because: The project is in alpha. Nothing is deployed, nobody holds data on disk, and no
caller depends on a published shape, so there is nothing to stay compatible with.

Do not ask for a migration, a legacy reader, a compatibility shim, a deprecation window,
or a release note telling an operator what breaks, when a storage layout, a record path,
a stored document's shape, an HTTP schema, or a public signature changes. A root written
by an earlier revision that stops loading is not a fault. Report such a change only when
the new code is wrong on its own terms.
