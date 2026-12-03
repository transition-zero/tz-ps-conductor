#!/usr/bin/env bash
# Install the last published release's wheel and fill a storage root with it, so that the
# branch's code can be asked to read what that release wrote.
#
# The wheel and the virtualenv are kept under the release's tag and reused, so one work
# directory serves every warehouse kind and a new release never reuses the old wheel.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
seeder="$here/seed_previous_release.py"

releases_per_page=100

repo=""
work=""
kind="NON_VERSIONED"
database_url=""

usage() {
  cat >&2 <<'TEXT'
Usage: seed-with-the-last-release.sh --work DIR [--kind KIND] [--database-url URL] [--repo OWNER/NAME]

  --work          the directory that holds the wheel, the virtualenv and the storage root
  --kind          NON_VERSIONED (the default), GIT or POSTGRESQL
  --database-url  the empty database a POSTGRESQL run fills, as an asyncpg url
  --repo          the GitHub repository the release is published in, by default the
                  one the checkout points at
TEXT
}

main() {
  parse_arguments "$@"
  mkdir -p "$work"
  local tag
  tag=$(find_the_last_release_tag)
  if [[ -z "$tag" ]]; then
    report_the_skip "no published release carries a wheel"
    return 0
  fi
  local wheel
  wheel=$(download_the_wheel "$tag")
  install_the_wheel "$tag" "$wheel"
  seed_the_root "$tag"
}

parse_arguments() {
  while (($# > 0)); do
    case "$1" in
      --work) work="$2" ;;
      --kind) kind="$2" ;;
      --database-url) database_url="$2" ;;
      --repo) repo="$2" ;;
      *)
        usage
        exit 64
        ;;
    esac
    shift 2
  done
  if [[ -z "$work" ]]; then
    usage
    exit 64
  fi
  case "$kind" in
    NON_VERSIONED | GIT | POSTGRESQL) ;;
    *)
      echo "The kind must be NON_VERSIONED, GIT or POSTGRESQL, not '$kind'" >&2
      exit 64
      ;;
  esac
  if [[ "$kind" == POSTGRESQL && -z "$database_url" ]]; then
    echo "A POSTGRESQL run needs --database-url" >&2
    exit 64
  fi
  validate_the_config_value "--work" "$work" "$work"
  validate_the_config_value "--database-url" "$database_url" "the url"
}

# The config document is built with printf, so a quote, a backslash or a control
# character would make it invalid JSON rather than fail. The database url carries a
# password, so the message names it rather than prints it.
validate_the_config_value() {
  local name="$1" value="$2" shown="$3"
  if [[ "$value" == *'"'* || "$value" == *'\'* || "$value" =~ [[:cntrl:]] ]]; then
    echo "$name must hold no quote, no backslash and no control character: $shown" >&2
    exit 64
  fi
}

# The release published most recently that is not a draft and carries a wheel. The
# listing is ordered by the day a release was created, not the day it was published, so
# the choice reads every page and sorts. gh runs the filter once for each page, so each
# page answers its own newest and the sort picks between them. A repository before its
# first release, and a fork that has published none, answer nothing. gh fills in
# {owner}/{repo} from the checkout the caller stands in.
find_the_last_release_tag() {
  local target='{owner}/{repo}'
  if [[ -n "$repo" ]]; then
    target="$repo"
  fi
  gh api --method GET "repos/$target/releases" -f "per_page=$releases_per_page" \
    --paginate --jq '
    map(select(.draft | not) | select(any(.assets[]; .name | endswith(".whl"))))
    | max_by(.published_at) | select(. != null) | "\(.published_at)\t\(.tag_name)"' |
    sort -r | awk -F'\t' 'NR == 1 { print $2 }'
}

download_the_wheel() {
  local tag="$1" directory="$work/wheel/$tag" wheels=()
  mkdir -p "$directory"
  shopt -s nullglob
  wheels=("$directory"/*.whl)
  if ((${#wheels[@]} == 0)); then
    gh release download "$tag" ${repo:+--repo "$repo"} --pattern '*.whl' --dir "$directory"
    wheels=("$directory"/*.whl)
  fi
  if ((${#wheels[@]} != 1)); then
    echo "Expected one wheel in $directory, found ${#wheels[@]}" >&2
    exit 1
  fi
  echo "${wheels[0]}"
}

# The postgresql extra as well, so one virtualenv serves all three kinds. The marker is
# written last, so a failed install is built again rather than used.
install_the_wheel() {
  local tag="$1" wheel="$2"
  if [[ -f "$(venv_for "$tag")/installed" ]]; then
    return
  fi
  rm -rf "$(venv_for "$tag")"
  uv venv "$(venv_for "$tag")"
  uv pip install --python "$(venv_for "$tag")/bin/python" "$wheel[postgresql]"
  touch "$(venv_for "$tag")/installed"
}

venv_for() {
  echo "$work/venv/$1"
}

seed_the_root() {
  local tag="$1" venv
  venv=$(venv_for "$tag")
  local root="$work/$kind/root"
  local manifest="$work/$kind/seeded.json"
  if [[ -e "$root" ]] && [[ -n "$(ls -A "$root" 2> /dev/null)" ]]; then
    echo "$root already holds a seeded root, and a second seeding of it fails on the" >&2
    echo "project the first one made. Remove it, or name another --work directory." >&2
    exit 1
  fi
  mkdir -p "$root"
  export TZ_PS_CONDUCTOR_CONFIG
  TZ_PS_CONDUCTOR_CONFIG=$(build_config "$root")
  if ! "$venv/bin/tz-ps-conductor" seed ||
    ! "$venv/bin/python" "$seeder" --manifest "$manifest" --root "$root" --kind "$kind" --tag "$tag"; then
    echo "The seeding failed under $tag, so this run proves nothing about reading" >&2
    echo "what that release wrote. Check the seeder against the API of $tag first." >&2
    exit 1
  fi
  echo "Seeded $root with $tag; $manifest says what it holds." >&2
}

build_config() {
  local root="$1" settings=""
  if [[ "$kind" == POSTGRESQL ]]; then
    settings=$(printf ',"warehouse_settings":{"url":"%s"}' "$database_url")
  fi
  printf '{"storage":{"root_path":"%s","warehouse_kind":"%s"%s}}' "$root" "$kind" "$settings"
}

report_the_skip() {
  local reason="$1"
  mkdir -p "$work/$kind"
  printf '{"skipped":"%s"}\n' "$reason" > "$work/$kind/seeded.json"
  echo "$reason, so nothing was seeded." >&2
}

main "$@"
