#!/usr/bin/env bash
# Build the exact deploy bundle, extract it to a fresh temp dir, and test that tree (AC38, AC39, AC82).
#   bash scripts/bundle-check.sh          run the full fake review under `env -i` with only PATH
#   bash scripts/bundle-check.sh --scan   scan the extract and the repo tree, with planted failures
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MODE="${1:-run}"
# The deploy bundle: what Vercel serves. Everything else is excluded by .vercelignore.
BUNDLE_PATHS=(api lib prompts schema public vercel.json package.json)

WORK="$(mktemp -d "${TMPDIR:-/tmp}/fm1-bundle.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

die() { echo "bundle-check: FAIL: $*" >&2; exit 1; }

# env -i must exist and work here. Fail, never skip.
command -v env >/dev/null || die "env not found"
probe="$(env -i PATH="$PATH" node -e "process.stdout.write('probe-ok')" 2>/dev/null)" || die "env -i cannot run node in this shell"
[ "$probe" = "probe-ok" ] || die "env -i probe returned '$probe'"

build_and_extract() {
  local out="$1"
  (cd "$ROOT" && tar -cf "$WORK/bundle.tar" "${BUNDLE_PATHS[@]}")
  mkdir -p "$out"
  tar -xf "$WORK/bundle.tar" -C "$out"
}

# ---------- scan helpers ----------
# Print one line per problem found in the extracted tree $1.
scan_extract() {
  local dir="$1" bad=0
  local pat='2ARCP-FM1|0x856014|SLOOP|dar2|C:\\Users'
  if grep -rIlE "$pat" "$dir" >/dev/null 2>&1; then
    echo "personal data string in: $(grep -rIlE "$pat" "$dir" | tr '\n' ' ')"; bad=1
  fi
  local files
  files="$(find "$dir" \( -name '.env*' -o -name '*.pem' -o -type d -name backups -o -type d -name fm-1 \) -print)"
  if [ -n "$files" ]; then echo "forbidden file or dir: $files" | tr '\n' ' '; echo; bad=1; fi
  return $bad
}

# List the files of a repo tree: git ls-files when a repo exists, else a walk.
list_tree() {
  local dir="$1"
  if git -C "$dir" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    git -C "$dir" ls-files
  else
    (cd "$dir" && find . -type f -not -path './node_modules/*' -not -path './.git/*' -not -path './test-results/*' | sed 's|^\./||')
    (cd "$dir" && find . -type d -name '.vercel' -not -path './node_modules/*' | sed 's|^\./||; s|$|/|')
  fi
}

# Files where "Bearer " is legitimate: the provider adapter and fake, tests, docs, and these scripts.
bearer_ok() {
  case "$1" in
    lib/providers/deepseek.mjs|lib/providers/fake.mjs|test/*|scripts/*|docs/*|README.md) return 0 ;;
    *) return 1 ;;
  esac
}

scan_repo() {
  local dir="$1" bad=0 f
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    case "$f" in
      .vercel/*|*/.vercel/*|.vercel/) echo "tracked .vercel: $f"; bad=1; continue ;;
      .env|.env.*|*/.env|*/.env.*) echo "tracked env file: $f"; bad=1; continue ;;
    esac
    [ -f "$dir/$f" ] || continue
    case "$f" in scripts/bundle-check.sh|scripts/mutations.mjs) continue ;; esac
    if grep -IqE 'sk-[A-Za-z0-9]{20,}' "$dir/$f"; then echo "key-like string in $f"; bad=1; fi
    if ! bearer_ok "$f" && grep -Iq 'Bearer ' "$dir/$f"; then echo "'Bearer ' in $f"; bad=1; fi
  done < <(list_tree "$dir")
  for needle in '.env*' '.vercel' 'node_modules'; do
    grep -qxF "$needle" "$dir/.gitignore" 2>/dev/null || { echo ".gitignore lacks $needle"; bad=1; }
  done
  return $bad
}

expect_fail() { # name, command...
  local name="$1"; shift
  if "$@" >/dev/null 2>&1; then echo "  plant '$name': NOT CAUGHT"; return 1; fi
  echo "  plant '$name': caught"
}

if [ "$MODE" = "--scan" ]; then
  EX="$WORK/extract"; build_and_extract "$EX"
  scan_extract "$EX" || die "extracted tree has problems (above)"
  echo "extract scan: clean"
  RC=0
  # Plants on a copy of the extract (AC39).
  P="$WORK/plant1"; cp -r "$EX" "$P"; : > "$P/.env"; expect_fail "empty .env" scan_extract "$P" || RC=1
  P="$WORK/plant2"; cp -r "$EX" "$P"; echo "x = 0x856014" > "$P/lib/planted.txt"; expect_fail "0x856014 string" scan_extract "$P" || RC=1
  P="$WORK/plant3"; cp -r "$EX" "$P"; mkdir -p "$P/backups"; echo x > "$P/backups/a.bin"; expect_fail "backups/ file" scan_extract "$P" || RC=1

  scan_repo "$ROOT" || die "repo tree has problems (above)"
  echo "repo scan: clean"
  # Plants on a copy of the repo tree (AC82).
  copy_repo() { mkdir -p "$1"; (cd "$ROOT" && tar -cf - --exclude=node_modules --exclude=.git --exclude=test-results .) | tar -xf - -C "$1"; }
  P="$WORK/rp1"; copy_repo "$P"; echo "const k = 'sk-abcdefghijklmnopqrstuvwxyz0123';" > "$P/lib/planted.mjs"; expect_fail "sk- key" scan_repo "$P" || RC=1
  P="$WORK/rp2"; copy_repo "$P"; echo "const h = 'Bearer abc';" > "$P/lib/planted.mjs"; expect_fail "Bearer" scan_repo "$P" || RC=1
  P="$WORK/rp3"; copy_repo "$P"; mkdir -p "$P/.vercel"; echo x > "$P/.vercel/project.json"; expect_fail "tracked .vercel" scan_repo "$P" || RC=1
  P="$WORK/rp4"; copy_repo "$P"; echo x > "$P/.env.local"; expect_fail "tracked .env" scan_repo "$P" || RC=1
  P="$WORK/rp5"; copy_repo "$P"; : > "$P/.gitignore"; expect_fail ".gitignore without entries" scan_repo "$P" || RC=1
  [ "$RC" -eq 0 ] || die "a plant was not caught"
  echo "bundle-check --scan: OK"
  exit 0
fi

[ "$MODE" = "run" ] || die "unknown argument: $MODE"
EX="$WORK/extract"; build_and_extract "$EX"
cp "$ROOT/scripts/bundle-harness.mjs" "$EX/bundle-harness.mjs"
[ ! -e "$EX/test" ] && [ ! -e "$EX/scripts" ] || die "bundle contains test or scripts"
out="$(cd "$EX" && env -i PATH="$PATH" node bundle-harness.mjs)" || die "harness failed"
echo "$out"
case "$out" in BUNDLE_OK*) ;; *) die "harness did not report BUNDLE_OK" ;; esac
echo "bundle-check: OK"
