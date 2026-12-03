#!/usr/bin/env bash
# Install the last published release's wheel and fill a storage root with it, so that the
# branch's code can be asked to read what that release wrote.
#
# The virtualenv and the downloaded wheel are reused when the work directory already
# holds them, so one directory serves every warehouse kind.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
seeder="$here/seed_previous_release.py"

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
    report_the_skip "no published release of $repo carries a wheel"
    return 0
  fi
  local wheel
  wheel=$(download_the_wheel "$tag")
  install_the_wheel "$wheel"
  seed_the_root "$tag" "$wheel"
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
}

# The newest release that is not a draft and carries a wheel. A repository before its
# first release, and a fork that has published none, answer nothing. gh fills in
# {owner}/{repo} from the checkout the caller stands in.
find_the_last_release_tag() {
  local target='{owner}/{repo}'
  if [[ -n "$repo" ]]; then
    target="$repo"
  fi
  gh api --method GET "repos/$target/releases" -f per_page=50 --jq '
    map(select(.draft | not) | select(any(.assets[]; .name | endswith(".whl"))))
    | .[0].tag_name // empty'
}

download_the_wheel() {
  local tag="$1" wheels=()
  mkdir -p "$work/wheel"
  shopt -s nullglob
  wheels=("$work/wheel"/*.whl)
  if ((${#wheels[@]} == 0)); then
    gh release download "$tag" ${repo:+--repo "$repo"} --pattern '*.whl' --dir "$work/wheel"
    wheels=("$work/wheel"/*.whl)
  fi
  if ((${#wheels[@]} != 1)); then
    echo "Expected one wheel in $work/wheel, found ${#wheels[@]}" >&2
    exit 1
  fi
  echo "${wheels[0]}"
}

# The postgresql extra as well, so one virtualenv serves all three kinds.
install_the_wheel() {
  local wheel="$1"
  if [[ -x "$work/venv/bin/python" ]]; then
    return
  fi
  uv venv "$work/venv"
  uv pip install --python "$work/venv/bin/python" "$wheel[postgresql]"
}

seed_the_root() {
  local tag="$1" wheel="$2"
  local root="$work/$kind/root"
  local manifest="$work/$kind/seeded.json"
  local version
  version=$(read_wheel_version "$wheel")
  mkdir -p "$root"
  export TZ_PS_CONDUCTOR_CONFIG
  TZ_PS_CONDUCTOR_CONFIG=$(build_config "$root")
  "$work/venv/bin/tz-ps-conductor" seed
  "$work/venv/bin/python" "$seeder" \
    --manifest "$manifest" --root "$root" --kind "$kind" --tag "$tag" --version "$version"
  echo "Seeded $root with $tag; $manifest says what it holds." >&2
}

read_wheel_version() {
  local name
  name=$(basename "$1")
  name=${name#*-}
  echo "${name%%-*}"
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
