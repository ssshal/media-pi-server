# About these reports

`smoke/` and `smoke2/` are **early smoke runs, kept only as examples of the
output format.** They were produced by an earlier revision of `run.mjs`, before
the report was finished, so their `run.json` is missing fields the current
harness writes (`film`, `rateLimitLimit`, the response bodies of failing API
calls) and their iteration rows name the film under a `movie` key.

Do not read them as a result. They were 3 cycles in total, all clean, run purely
to prove the browser plumbing worked.

Every run after this point writes its own `run-<timestamp>/` directory. Read
`summary.md` in the newest one, and treat `run.json` as the evidence.
