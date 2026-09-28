# Opening a build's draft PR

Adapted from the team's `/pr` skill, for tz-ps-composer only: base `main`, work tracked in
GitHub issues.

```bash
git log origin/main...HEAD --oneline
git diff origin/main...HEAD
```

Body, kept short:

```markdown
**Issue**: #<number> — <issue title>

**Description**: <one or two sentences on the change>

**Why**: <one sentence>

**What**
- <two to four bullets on the shape of the solution, no line-level detail>

**Test**: <the test that pins it, and what was broken to prove it fails without the fix>

Closes #<number>

Built by the nightly run on <YYYY-MM-DD>. Needs review before it is marked ready.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
```

For a change to what a screen shows, put this line first in the body:
`> **Screenshots needed** — the nightly run has no browser; a local session adds them.`

```bash
R=repos/transition-zero/tz-ps-composer
number=$(gh api "$R/pulls" -f title="<title under 70 characters>" -f head=<branch> \
  -f base=main -F body=@<file> -F draft=true --jq .number)
gh api -X POST "$R/issues/$number/labels" -f "labels[]=nightly:generated"
```

The title stands alone, with no issue-number prefix. Never mark the PR ready and never
request a reviewer.
