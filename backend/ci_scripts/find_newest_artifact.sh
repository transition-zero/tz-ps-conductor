#!/usr/bin/env bash
# The run id of the newest unexpired artifact of one name, from this branch when it has
# one and from the default branch otherwise, or nothing. The caller holds actions: read
# and GH_TOKEN, and passes the run id to actions/download-artifact.
#
# Usage: find_newest_artifact.sh <artifact name>
set -euo pipefail

name="$1"
default_branch=$(gh api "repos/$GITHUB_REPOSITORY" --jq .default_branch)
gh api --paginate "repos/$GITHUB_REPOSITORY/actions/artifacts?name=$name&per_page=100" \
  --jq '.artifacts[] | select(.expired | not)' |
  jq --raw-output --slurp --arg branch "$GITHUB_REF_NAME" --arg default "$default_branch" '
    def newest($name): map(select(.workflow_run.head_branch == $name)) | max_by(.created_at) | .workflow_run.id;
    newest($branch) // newest($default) // empty'
