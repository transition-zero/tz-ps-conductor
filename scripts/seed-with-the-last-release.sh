#!/usr/bin/env bash
# Install a published release's wheel and fill a storage root with it, so that the
# branch's code can be asked to read what that release wrote. `--release newest` (the
# default) takes the release published most recently. `--release full` takes the newest
# full release when the newest is a pre-release, because most people upgrade from the last
# full release, not from a release candidate; when the newest is a full release, or none
# is published yet, there is no second release to read, and the run seeds nothing.
#
# The wheel and the virtualenv are kept under the release's repository and tag and reused,
# so one work directory serves every warehouse kind and a new release never reuses the old
# wheel.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
seeder="$here/fill_a_root_with_the_last_release.py"

releases_per_page=100

repo=""
work=""
kind="NON_VERSIONED"
release="newest"
database_url=""

usage() {
  cat >&2 <<'TEXT'
Usage: seed-with-the-last-release.sh --work DIR [--kind KIND] [--release RELEASE]
                                    [--database-url URL] [--repo OWNER/NAME]

  --work          the directory that holds the wheel, the virtualenv and the storage root
  --kind          NON_VERSIONED (the default), GIT or POSTGRESQL
  --release       newest (the default), or full: the newest full release, when a
                  pre-release is newer; it fills DIR/full/KIND rather than DIR/KIND, and
                  exits 0 having filled nothing when there is no such release
  --database-url  the empty database a POSTGRESQL run fills, as an asyncpg url
  --repo          the GitHub repository the release is published in, by default the
                  one the checkout points at
TEXT
}

main() {
  parse_arguments "$@"
  mkdir -p "$work"
  # An absolute root, so the config document and the manifest name the same directory
  # whatever folder the reader runs in.
  work=$(cd "$work" && pwd)
  # Checked again, because the folders above the one the caller named are in it now.
  validate_the_config_value "--work" "$work" "$work"
  local releases chosen
  releases=$(find_the_last_releases)
  if [[ -z "$releases" ]]; then
    echo "No published release carries a wheel, or the listing could not be read, so" >&2
    echo "there is nothing to read back. Check the listing and the names of its assets." >&2
    exit 1
  fi
  if [[ "$release" == newest ]]; then
    chosen=$(sed -n 1p <<< "$releases")
  else
    chosen=$(sed -n 2p <<< "$releases")
    if [[ -z "$chosen" ]]; then
      echo "The newest release, $(sed -n 1p <<< "$releases" | cut -f 2), is a full release, or" >&2
      echo "no full release is published, so there is no second release to read." >&2
      # The read-back tests skip on this file alone, so a seeding that wrote nothing
      # for another reason fails them rather than passing unread.
      mkdir -p "$work/full/$kind"
      : > "$work/full/$kind/no-second-release"
      exit 0
    fi
  fi
  local published="${chosen%%$'\t'*}" tag="${chosen##*$'\t'}"
  local wheel
  wheel=$(download_the_wheel "$tag")
  # The token reads the listing and downloads the wheel, and nothing after this line
  # needs it. The release's own code runs below, and it must not receive a credential.
  unset GH_TOKEN
  install_the_wheel "$tag" "$wheel" "$published"
  seed_the_root "$tag"
}

parse_arguments() {
  while (($# > 0)); do
    case "$1" in
      --work) work="$2" ;;
      --kind) kind="$2" ;;
      --release) release="$2" ;;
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
  case "$release" in
    newest | full) ;;
    *)
      echo "The release must be newest or full, not '$release'" >&2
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

# The releases the work directory is pinned to, and the listing's answer when it holds
# none: the newest release on the first line, and the newest full release on the second
# when it is not the newest. Every warehouse kind and both releases of one run read one
# listing, because a release published between two seedings would leave the run with no
# answer about either release, and because a listing one seeding cannot read would
# otherwise cost that seeding its root. `make seed-with-the-last-release` removes the pin,
# so a person always gets the newest.
find_the_last_releases() {
  local kept answer
  kept="$work/$(name_the_repository)/release"
  if [[ -s "$kept" ]]; then
    echo "This work directory is pinned to $(cut -f 2 "$kept" | paste -s -d ' ' -); remove" >&2
    echo "$kept for the releases published most recently." >&2
    cat "$kept"
    return
  fi
  # A pinned answer must come from a listing that was read to its end: gh prints a page
  # before it fails, so a partial listing would pin a release that is not the last one.
  if ! answer=$(ask_the_listing_for_the_last_releases); then
    echo "The release listing could not be read to its end, so this run proves nothing" >&2
    echo "about what the last release wrote. Check the listing, then run again." >&2
    exit 1
  fi
  if [[ -n "$answer" ]]; then
    mkdir -p "$(dirname "$kept")"
    printf '%s\n' "$answer" > "$kept"
  fi
  printf '%s' "$answer"
}

# The release published most recently that is not a draft, is not a nightly and carries a
# wheel, then the newest such release GitHub does not mark a pre-release when it is not
# the same one, each as its publication date and its tag. A nightly is left out because
# the data a person holds comes from a release they installed: a chain of nights never
# reads an rc's root again, and one night can drop the reader that another night's layout
# needs (owner, 2026-12-04). The listing is ordered by the day a release was created, not
# the day it was published, so the choice reads every page and sorts. gh runs the filter
# once for each page, so each page answers its own newest of each sort, and the sort picks
# between them. A repository before its first release, and a fork that has published none,
# answer nothing. gh fills in {owner}/{repo} from the checkout the caller stands in.
ask_the_listing_for_the_last_releases() {
  local target='{owner}/{repo}'
  if [[ -n "$repo" ]]; then
    target="$repo"
  fi
  gh api --method GET "repos/$target/releases" -f "per_page=$releases_per_page" \
    --paginate --jq '
    map(select(.draft | not) | select(.tag_name | contains("nightly") | not)
        | select(any(.assets[]; .name | endswith(".whl"))))
    | (max_by(.published_at) | select(. != null) | "newest\t\(.published_at)\t\(.tag_name)"),
      (map(select(.prerelease | not)) | max_by(.published_at) | select(. != null)
        | "full\t\(.published_at)\t\(.tag_name)")' |
    sort -r | awk -F'\t' '
      $1 == "newest" && newest == "" { newest = $2 "\t" $3 }
      $1 == "full" && full == "" { full = $2 "\t" $3 }
      END {
        if (newest != "") print newest
        if (full != "" && full != newest) print full
      }'
}

download_the_wheel() {
  local tag="$1" directory staging wheels=()
  directory="$work/wheel/$(name_the_cache "$tag")"
  mkdir -p "$directory"
  shopt -s nullglob
  wheels=("$directory"/*.whl)
  if ((${#wheels[@]} == 0)); then
    # Downloaded beside the folder and moved in, so an interrupted download leaves no
    # half a wheel that every later run of this work directory would install.
    staging="$directory.downloading"
    rm -rf "$staging"
    mkdir -p "$staging"
    # The status is read here, because this function runs inside a command substitution,
    # where bash turns errexit off: a download that failed after it wrote part of a file
    # would otherwise be moved in and installed by every later run.
    if ! gh release download "$tag" ${repo:+--repo "$repo"} --pattern '*.whl' --dir "$staging"; then
      rm -rf "$staging"
      echo "The wheel of $tag could not be downloaded, so there is nothing to read back." >&2
      return 1
    fi
    mv "$staging"/*.whl "$directory"/
    rm -rf "$staging"
    wheels=("$directory"/*.whl)
  fi
  if ((${#wheels[@]} != 1)); then
    echo "Expected one wheel in $directory, found ${#wheels[@]}" >&2
    exit 1
  fi
  echo "${wheels[0]}"
}

# The postgresql extra as well, so one virtualenv serves all three kinds. The dependencies
# are held to the ones that were published when the release was, so the install reads the
# parquet and the documents that a person's own install of that release wrote, rather than
# whatever a newer dependency writes today. The marker is written last, so a failed
# install is built again rather than used.
install_the_wheel() {
  local tag="$1" wheel="$2" published="$3" venv floor
  venv=$(venv_for "$tag")
  if [[ -f "$venv/installed" ]]; then
    return
  fi
  rm -rf "$venv"
  floor=$(find_the_python_floor "$wheel")
  # The branch's python must not reach the release's virtualenv: a branch that raises its
  # floor above the release's would fail the install rather than a read.
  unset UV_PYTHON
  # Built from the work directory, because uv reads the .python-version of the folder it
  # runs in, and the branch's own pin sits beside this script.
  (cd "$work" && uv venv ${floor:+--python "$floor"} "$venv")
  uv pip install --python "$venv/bin/python" --exclude-newer "$published" "$wheel[postgresql]"
  touch "$venv/installed"
}

# The oldest python the wheel's own metadata allows, and nothing when it names none. A
# wheel unzip cannot read answers nothing as well, so uv then chooses the python itself.
find_the_python_floor() {
  local wheel="$1"
  { unzip -p "$wheel" '*.dist-info/METADATA' 2> /dev/null || true; } |
    awk -F'[>=, ]+' '/^Requires-Python:/ {
      for (field = 2; field <= NF; field++) {
        if ($field ~ /^[0-9]+\.[0-9]+$/) {
          print $field
          exit
        }
      }
    }'
}

venv_for() {
  echo "$work/venv/$(name_the_cache "$1")"
}

# The repository as well as the tag, because two repositories can both publish one tag.
# The owner and the name stay two folders, so `a-b/c` and `a/b-c` cannot meet.
name_the_cache() {
  echo "$(name_the_repository)/$1"
}

name_the_repository() {
  if [[ -z "$repo" ]]; then
    echo "this-checkout"
    return
  fi
  echo "$repo"
}

seed_the_root() {
  local tag="$1" venv seeding="$work/$kind"
  venv=$(venv_for "$tag")
  if [[ "$release" == full ]]; then
    seeding="$work/full/$kind"
  fi
  local root="$seeding/root"
  local manifest="$seeding/seeded.json"
  if [[ -e "$root" ]] && [[ -n "$(ls -A "$root" 2> /dev/null)" ]]; then
    echo "$root already holds a seeded root, and a second seeding of it fails on the" >&2
    echo "project the first one made. Remove it, or name another --work directory." >&2
    exit 1
  fi
  mkdir -p "$root"
  export TZ_PS_CONDUCTOR_CONFIG
  TZ_PS_CONDUCTOR_CONFIG=$(build_config "$root")
  local status=0
  "$venv/bin/tz-ps-conductor" seed || status=$?
  if ((status == 0)); then
    "$venv/bin/python" "$seeder" \
      --manifest "$manifest" --root "$root" --kind "$kind" --tag "$tag" || status=$?
  fi
  if ((status != 0)); then
    echo "The seeding ended $status under $tag, so this run proves nothing about reading" >&2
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

main "$@"
