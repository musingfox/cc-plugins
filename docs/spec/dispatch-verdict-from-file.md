---
id: dispatch-verdict-from-file
status: accepted
scope:
  - "muster/src/report.ts"
  - "muster/src/session.ts"
verify: check:cd muster && bun test tests/report.spec.ts
related: [judge-seats-cannot-edit]
source: null
adr: docs/decisions/0003-muster-replaces-pi-dispatch-and-agy-dispatch.md
---
A dispatched worker's verdict is read from one agreed file, never extracted by
parsing a transcript or a session jsonl. muster writes `<RUNDIR>/REPORT.md`
from the worker's final message of each turn (`writeTurnReport` in
`muster/src/report.ts`), and its first line alone decides the run's state:

    DONE      the run is done; the lines after it hold what the commits do not show
    BLOCKED   the worker cannot finish; the lines after it say what it needs
    anything else: malformed; no report at all: idle, or dead with no turn end

The coordinator routes on that state: `done` goes to independent review (the
coordinator re-runs the check — a mismatch with the worker's claim is itself a
high-signal finding), `blocked` goes to replan, and `malformed` or `dead`
is a mechanical failure needing no judgement seat.

Reading `events.jsonl` is legitimate for exactly one purpose: recovering the
cause (quota, auth, model) of a mechanical failure. It is never a source of task
completion semantics — `exit-reason=turn-ended` proves the turn ended, not
that the work is done.

The verify runs muster's report tests, which pin the first-line rule. They do
not cover the prohibition on transcript parsing, which stays prose.
