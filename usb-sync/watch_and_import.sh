#!/bin/bash
# Import films as they land in the Pi's inbox, until the plan is exhausted.
# The rsync is still filling the inbox, so this polls rather than assuming a
# complete batch. Each pass is idempotent: import_films.py skips anything
# already in its ledger.
cd /Users/htunaunglinn/Development/sss/projects/media-pi-server/usb-sync || exit 1

MAX_PASSES=120
for pass in $(seq 1 $MAX_PASSES); do
  done_count=$(python3 -c "import json;print(len(json.load(open('films_imported.json'))['imported']))" 2>/dev/null || echo 0)
  total=$(python3 -c "import json;print(len(json.load(open('film_plan.json'))))")
  echo "=== pass $pass  (imported $done_count/$total) ==="

  if [ "$done_count" -ge "$total" ]; then
    echo "ALL DONE"
    break
  fi

  # is the rsync still alive? if not and nothing is left to import, stop.
  out=$(timeout 1700 python3 import_films.py 2>&1)
  echo "$out" | grep -E '^\s+\[|imported [0-9]+, failed|ready to import' || true

  n=$(echo "$out" | grep -cE '^\s+\[')
  if [ "$n" -eq 0 ]; then
    # nothing arrived this pass; wait for the transfer to deliver more
    if ! pgrep -f "rsync -a --partial --files-from" >/dev/null 2>&1; then
      echo "rsync finished and no more files are ready — stopping"
      break
    fi
    sleep 45
  fi
done

echo
echo "=== final ==="
python3 -c "
import json
led=json.load(open('/Users/htunaunglinn/Development/sss/projects/media-pi-server/usb-sync/films_imported.json'))['imported']
plan=json.load(open('/Users/htunaunglinn/Development/sss/projects/media-pi-server/usb-sync/film_plan.json'))
print(f'  imported {len(led)} of {len(plan)}')
miss=[p['file'] for p in plan if p['file'] not in led]
for m in miss[:15]: print('  not imported:', m)
"
