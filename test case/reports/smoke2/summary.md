# Watch-then-back scenario — 2026-10-23_05-01-11

- **Target:** http://entertainment.local
- **Iterations:** 3 (mode `during`, entry `mixed`, watch 5s, 2 back press(es))
- **Failures:** 0 of 3 (0%)
- **Harness errors:** 0
- **Rate-limit floor observed:** 470 of 600/min
- **Median requests per iteration:** 68

## Where it broke

No error page was seen in this run.

## Requests by status

| status | count |
|---|---|
| 200 | 184 |
| 206 | 10 |
| aborted/failed | 1 |

## Per iteration

| # | film | mode | entry | result | requests | rl-remaining |
|---|---|---|---|---|---|---|
| 1 | Bholaa | during | / | clean | 69 | 532 |
| 2 | Alive | during | /browse | clean | 58 | 504 |
| 3 | Guitar Love Songs Instrumental Relaxing Guitar Music Fingerstyle Acoustic Covers | during | / | clean | 68 | 470 |

## Reproduce

```bash
cd "/Users/htunaunglinn/Development/sss/projects/media-pi-server"
node "test case/run.mjs" --iterations=3 --mode=during --entry=mixed --watch-seconds=5 --backs=2
```
