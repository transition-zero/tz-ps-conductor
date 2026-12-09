#!/usr/bin/env bash
#
# Every commit must certify the Developer Certificate of Origin (see the DCO
# file at the repository root) with a `Signed-off-by` trailer whose email
# matches the commit's author. `git commit -s` writes one; `git rebase
# --signoff <base>` adds one to a branch already written.
#
# Usage: scripts/check_dco.sh [<base>] [<head>] [<pull request number>]
# Defaults to the commits this branch adds on top of origin/main.
#
# Merge commits are exempt: their content is signed off on the commits they
# merge, and the person merging did not write it.
#
# DCO_REQUIRED_FROM_PULL_REQUEST turns the check on. It holds the number of the
# first pull request that must carry a trailer, and the workflow reads it from a
# repository variable of the same name. Until it holds a number, no commit needs a
# trailer: the project signs its commits off from the day it chooses, without
# rewriting a branch written before it. A pull request numbered below it is exempt
# whole, because no later commit can add a trailer to an earlier one. The gate reads
# a pull request number and not the commit's author date, because an author sets
# their own author date and cannot choose a pull request number.
#
# A commit authored by a bot still needs a sign-off trailer, but its address
# need not match the author. A bot authors from the account address GitHub
# gives it and signs off as the service that runs it — Dependabot authors as
# `…[bot]@users.noreply.github.com` and signs off as `support@github.com` —
# and there is no person behind either address for the match to identify.
#
# Self-contained (no network, no external tools) so it runs identically from a
# terminal and in CI.
set -euo pipefail

base="${1:-origin/main}"
head="${2:-HEAD}"
pull_request="${3:-}"

required_from="${DCO_REQUIRED_FROM_PULL_REQUEST:-}"

if [ -z "$required_from" ]; then
  echo "DCO_REQUIRED_FROM_PULL_REQUEST is not set, so no commit needs a Signed-off-by"
  echo "trailer yet. Set the repository variable of that name to the number of the first"
  echo "pull request that must carry one. To check this branch meanwhile, run:"
  echo "  DCO_REQUIRED_FROM_PULL_REQUEST=0 ${0}"
  exit 0
fi

case "$required_from" in
  *[!0-9]*)
    echo "DCO_REQUIRED_FROM_PULL_REQUEST must be a pull request number in digits," >&2
    echo "not '${required_from}'." >&2
    exit 64
    ;;
esac

# On a pull_request event the runner sets GITHUB_REF to refs/pull/<number>/merge. It
# wins over the argument: the workflow file is the pull request's own copy and could
# pass a number of its own choosing, while the runner's value is not the author's to set.
case "${GITHUB_REF:-}" in
  refs/pull/*)
    pull_request="${GITHUB_REF#refs/pull/}"
    pull_request="${pull_request%%/*}"
    ;;
esac

if [ -n "$pull_request" ]; then
  case "$pull_request" in
    *[!0-9]*)
      echo "The pull request number must be digits, not '${pull_request}'." >&2
      exit 64
      ;;
  esac
  if [ "$pull_request" -lt "$required_from" ]; then
    echo "Pull request ${pull_request} is numbered below ${required_from}, the first that"
    echo "must carry a sign-off, so none of its commits needs a Signed-off-by trailer."
    exit 0
  fi
fi

range="$(git merge-base "$base" "$head")..$head"

# Says why a commit fails the check, completing "Commit <sha> …", or says
# nothing at all if it passes.
explain_missing_sign_off() {
  local sha="$1"
  local author_email author_name sign_offs

  author_email="$(git show -s --format='%ae' "$sha")"
  author_name="$(git show -s --format='%an' "$sha")"

  # git's own trailer parser, so a line that only looks like a trailer does not
  # count: a trailer lives in the last paragraph of the message.
  sign_offs="$(git show -s --format='%(trailers:key=Signed-off-by,valueonly)' "$sha")"

  # GitHub names a bot account `<something>[bot]`, and gives it an address of
  # the form `<id>+<something>[bot]@users.noreply.github.com`.
  if [[ "$author_name" == *"[bot]" || "$author_email" == *"[bot]@users.noreply.github.com" ]]; then
    if [ -z "$sign_offs" ]; then
      echo "is authored by the bot ${author_name} and carries no Signed-off-by trailer"
    fi
    return
  fi

  # The address is matched as a fixed string, since an address may hold a regex
  # metacharacter (`jane+conductor@example.com`), and case-insensitively, since
  # git preserves whatever case the author configured.
  if printf '%s\n' "$sign_offs" | grep -iFq "<${author_email}>"; then
    return
  fi

  # GitHub gives each account two noreply addresses, `<login>@` and `<id>+<login>@`,
  # and authors a squash merge from whichever the account's settings name, which need
  # not be the one its author signs off with.
  local login
  login="$(github_noreply_login "$author_email")"
  if [ -n "$login" ]; then
    local sign_off
    while IFS= read -r sign_off; do
      sign_off="${sign_off##*<}"
      if [ "$(github_noreply_login "${sign_off%%>*}")" = "$login" ]; then
        return
      fi
    done <<< "$sign_offs"
  fi

  echo "is not signed off by its author <${author_email}>"
}

# The login a GitHub noreply address names, lowercased, or nothing for any other address.
github_noreply_login() {
  local address
  address="$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')"
  if [[ "$address" =~ ^([0-9]+\+)?([^@+]+)@users\.noreply\.github\.com$ ]]; then
    printf '%s' "${BASH_REMATCH[2]}"
  fi
}

# List the commits before reading them. `while ... < <(git rev-list)` runs the list in a
# subshell whose failure neither `set -e` nor the loop sees, so a range that cannot be
# listed would read as a range with no commit in it.
commits="$(git rev-list --no-merges "$range")"

status=0
while IFS= read -r sha; do
  [ -z "$sha" ] && continue

  reason="$(explain_missing_sign_off "$sha")"
  [ -z "$reason" ] && continue

  echo "::error::Commit ${sha} ${reason}." >&2
  echo "MISSING SIGN-OFF  ${sha:0:12}  $(git show -s --format='%s' "$sha")" >&2
  status=1
done <<< "$commits"

if [ "$status" -ne 0 ]; then
  echo "" >&2
  echo "Each commit needs a trailer naming its author, e.g." >&2
  echo "  Signed-off-by: Jane Developer <jane@example.com>" >&2
  echo "" >&2
  echo "Add one to every commit on this branch with:" >&2
  echo "  git rebase --signoff ${base}" >&2
  echo "" >&2
  echo "and use 'git commit -s' from now on." >&2
fi
exit "$status"
