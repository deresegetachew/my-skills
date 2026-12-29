#!/usr/bin/env bash
# Make a new story folder that builds and plays at once: no keys, no pictures, no voices.
#   new-story.sh <dir> [--no-code]
set -euo pipefail
usage() { echo "usage: new-story.sh <new-or-empty-dir> [--no-code]" >&2; exit 2; }
dir="" code=1
for arg in "$@"; do
  case "$arg" in
    --no-code) code=0 ;;
    -*) usage ;;
    *) [ -z "$dir" ] || usage; dir="$arg" ;;
  esac
done
[ -n "$dir" ] || usage
command -v python3 >/dev/null || { echo "python3 is needed" >&2; exit 1; }
command -v node >/dev/null || { echo "node 22 or newer is needed (for the check, and to pack the code)" >&2; exit 1; }
if [ -e "$dir" ] && [ -n "$(ls -A "$dir" 2>/dev/null)" ]; then
  echo "$dir is not empty; nothing was changed. Name a new folder." >&2; exit 1
fi
mkdir -p "$dir"
cp -R "$(cd "$(dirname "$0")" && pwd)/story/." "$dir/"
rm -rf "$dir/dist" "$dir/code.js" "$dir/__pycache__"
if [ "$code" = 0 ]; then
  rm -rf "$dir/code" "$dir/build-code.mjs"
  python3 - "$dir/story.config.json" <<'PY'
import json, sys
path = sys.argv[1]
config = json.load(open(path, encoding='utf-8'))
for name in ('code', 'codeReadme', 'peekCode'): config.pop(name, None)
for recap in config.get('recaps', {}).values(): recap.pop('code', None)
for board in config.get('boards', {}).values(): board['real'] = ''
json.dump(config, open(path, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
PY
fi
(cd "$dir" && python3 sounds.py && python3 pack.py)
echo
echo "Made $dir"
echo "  cd $dir && npm install && npm run check && npm start"
