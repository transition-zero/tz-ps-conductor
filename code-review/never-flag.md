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
from:
because: We do not care about legacy layouts. If the persistence layer is breaking we do not need a migration. The repo is not being used by anyone yet, so it does not matter.

Do not ask for a migration, a legacy reader, or backwards compatibility when a storage layout or a record path changes. This repository holds no deployed data and no users, so an existing file that stops loading is not a fault. Report a storage change only when the new code is wrong on its own terms.
