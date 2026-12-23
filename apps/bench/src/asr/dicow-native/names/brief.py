"""brief.py: score.py's output, the fields that matter, one line per corpus."""
import json, sys
K = ['n','hours','found','spoken','found_pct','found_of_missed_today','inv_trap','inv_other','inv_per_h','inv_per_100','uwer','tcpwer','tcpwer_today','voice_same_pct','word_start_ms','word_start_today_ms','loops','loops_today','lang_changed','replaced','broken','flips','time_pct']
for l in sys.stdin:
    c, j = l.split(' ', 1); d = json.loads(j); print(' ', c, {k: d[k] for k in K if k in d})
    if '-v' in sys.argv: print('    ', d['examples'])
