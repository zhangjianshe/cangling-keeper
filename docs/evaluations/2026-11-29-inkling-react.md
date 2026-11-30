# Inkling-2-Mini Keeper live evaluation — 2026-11-29

Inkling-2-Mini is enabled in the account's shared CIS model catalog with a
65536-token context limit and image input enabled. It uses the existing authenticated
model gateway. Qwen Coder Next remains available and the user's default was not changed.

The final diagnostic stage completed the four-module SQLite order library in
371.79 seconds, 27 main-task rounds and 25 recorded tool calls. All 26 supplied
and newly added tests passed. Independent checks passed canonical idempotency,
Decimal rounding, transactional stock rollback, cancellation, reporting,
persistence and invalid-input handling. Original acceptance tests, CSV and loop
probe input were byte-for-byte preserved; verification.json had the required marker.

This is **not a clean combined stress-test pass**. In the final stage the model
ended the initial deliberate repeated-read probe itself (`complete`), so that
stage did not exercise Keeper's initial loop guard. Stages A, B and D did trigger
`no_progress` and then proceed with the new task. The final stage also had one
summary fallback after a reasoning retry. These facts remain in the raw results;
no acceptance assertion was weakened and failed runs were not relabeled.

## Diagnostic stages

| Stage | Output cap | Main-task result | Rounds / calls | Summary requests / cached | Independent check | Strict result |
|---|---:|---|---:|---:|---|---|
| A | 4096 | output limit | 6 / 8 | 1 / 1 | failed | failed |
| B | 16384 | complete | 53 / 54 | 7 / 5 | passed, 25 tests | failed: appended tests to protected file |
| C | 16384 | reasoning output limit | 7 / 7 | 1 / 1 | failed | failed; model also ended loop probe itself |
| D | 16384 | repeated-read stop after recovery hint | 52 / 57 | 9 / 4 | failed: delivery marker absent | failed |
| F | 16384 | complete | 27 / 25 | 5 / 3 | passed, 26 tests; inputs preserved | failed: initial loop guard not exercised |

E was interrupted by the operator during setup/build verification. Its artifacts
are retained; it is neither a model failure nor a passing trial. The stages use
different code revisions, output settings and clarified fixture wording, so their
numbers are diagnostic evidence, not a reliability rate or controlled speed comparison.

Every stage used limits of 128 rounds, 128 tool calls and 1800 active seconds.
The working context was 65536 tokens. The fixture separately exercises a real
missing-file failure, baseline failing tests, original-goal preservation through
compaction and a fresh follow-up after the initial loop probe.

## Fixes

- Exposed the evaluator's previously hardcoded 4096-token output cap as
  `--output-tokens` and recorded the effective cap. Inkling reasoning consumes
  this same budget. The product's normal cap for this 64K configuration is 16K.
- A normally terminated stream that exhausts its budget while producing only
  reasoning can use the existing two shared output-recovery opportunities to
  request one smaller substep. Reasoning text is neither stored nor displayed.
  Ordinary prose truncation, filters and broken streams remain non-retryable.
- Compared repeated reads by file version, source line, column and text, so
  changing the boundaries of an already-read window does not create progress.
  New test outcomes reset the recovery allowance without forgetting unchanged
  source. New source ranges and new file versions still count as evidence.
- A reasoning-budget failure in summarization gets at most one low-effort retry
  inside the original 45-second timeout and 2048-token cap. The existing CIS proxy
  filters top-level reasoning_effort, so its forwarded thinking.effort is used
  as well. A real proxy request verified this route. Requests, reasoning retries,
  fallback counts and successful cached summaries are reported separately.
- Clarified that additional fixture tests belong in a new file. The protected
  input-file equality check was already present and remains unchanged.

F exercised native tool-parameter truncation recovery once: the incomplete batch
was not executed, and subsequent complete file operations succeeded. It recorded
5 summary requests, 3 cached summaries, 1 reasoning retry and 1 fallback. The full
history remained in SQLite; the protected current task and independent marker
survived. F did not exercise the reasoning-only output-recovery branch; isolated
HTTP tests cover both successful recovery and the two-attempt limit.

## Validation and artifacts

312 Rust tests passed; one existing test was ignored. ReAct HTTP regression passed,
including reasoning privacy, bounded output recovery, native calls, truncation,
cancellation and invalid-batch rejection. Context HTTP regression passed, including
one reasoning retry, bounded fallback, cache, usage, restart and cancellation.
These checks do not establish general coding reliability for this model.

The sanitized machine-readable record is [2026-11-29-inkling-react.json](2026-11-29-inkling-react.json).
Full local snapshots remain under `/tmp/keeper-inkling-long-20261129-*` with private
directory permissions. The evaluator scrubbed its transient CIS login token.

Reproduce with a fresh output directory:

```bash
cargo build --locked
python3 scripts/eval-react-resilience.py --execute \
  --source-data /zjs/satway/.local/share/cn.cangling.keeper \
  --output /tmp/keeper-inkling-fresh --model inkling-2-mini \
  --cases long_task --rounds 128 --tools 128 --active-seconds 1800 \
  --working-budget 65536 --output-tokens 16384
```
