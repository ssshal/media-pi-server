# Watch-then-back scenario — 2026-10-23_04-55-03

- **Target:** http://entertainment.local
- **Iterations:** 1 (mode `during`, entry `home`, watch 5s, 2 back press(es))
- **Failures:** 0 of 1 (0%)
- **Harness errors:** 0
- **Rate-limit floor observed:** 521 of 600/min
- **Median requests per iteration:** 112

## Where it broke

No error page was seen in this run.

## Requests by status

| status | count |
|---|---|
| 200 | 95 |
| 206 | 3 |
| no-response | 14 |

## Per iteration

| # | film | mode | entry | result | requests | rl-remaining |
|---|---|---|---|---|---|---|
| 1 | Bholaa | during | / | clean | 112 | 547 |

## Reproduce

```bash
cd "/Users/htunaunglinn/Development/sss/projects/media-pi-server"
node "test case/run.mjs" --iterations=1 --mode=during --entry=home --watch-seconds=5 --backs=2
```
