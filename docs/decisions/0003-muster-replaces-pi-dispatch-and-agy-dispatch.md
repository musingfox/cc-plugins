---
status: accepted
date: 2026-12-20
decision-makers: musingfox
---

# muster is the one dispatch plugin; pi-dispatch and agy-dispatch are retired

## Context and Problem Statement

[ADR-0001](0001-muster-drives-unattended-claude-workers-over-acp.md) kept pi-dispatch and deferred replacing it "after muster supports a second agent kind". muster now runs claude, grok, omp and agy (`muster/src/launch.ts`), so the condition is met.

Usage on 2026-12-20: pi-dispatch's last run was 2026-09-24. muster's log holds 159 runs since (97 claude, 23 omp, 23 agy, 16 grok). pi-dispatch's routed command already ran omp, which muster reaches with `--agent omp`.

The question is whether the repo should keep several dispatch skills, each with its own trigger, or one.

## Considered Options

* Two skills: `muster:dispatch` for one-shot work and `muster:acp` for ongoing work.
* One skill, and keep pi-dispatch.
* One skill; retire pi-dispatch and agy-dispatch.

## Decision Outcome

Chosen option: "one skill; retire pi-dispatch and agy-dispatch", because a one-shot dispatch is a muster run that is never followed up: the run ends after one turn, and a followup is optional. A second skill adds a competing trigger and no capability.

### Consequences

* Good, because there is one trigger, one set of verbs (`answer`, `followup`, `clean`) and one record format (`events.jsonl`, report file) for every agent kind; each kind keeps its own fence (muster/skills/muster/SKILL.md, Confinement).
* Bad, because these are lost on purpose:
  * pi-dispatch's `QUOTA` tagging and sibling abort. An earlier decision held that a quota shortfall is solved by paying or by automatic fallback, not by retry.
  * the name registry, peek, pi-probe, `PI_WRITABLE_FILES` and fire-and-forget start.
  * agy-review's plan-mode read-only, its JSON findings schema and its review of uncommitted work.
* Kept: cross-family review, now a muster run with `--agent agy` (`muster/skills/muster/SKILL.md`, the paragraph after the `--agent` paragraph).
* Not supported by either design: changing a worker's model mid-run. A new run with `--base` continues the branch.
* The specs `quota-ends-the-batch`, `dispatch-write-targets-declared` and `cross-plugin-runtime-resolution` are superseded by this decision and kept as history. `judge-seats-cannot-edit` stays accepted with pi-dispatch dropped from its scope. `dispatch-verdict-from-file` stays accepted, rewritten for muster's `REPORT.md`, since method's scripts dispatch no worker.

## Pros and Cons of the Options

### Two skills

* Bad, because the two triggers compete for the same request and the split adds no capability.

### One skill, keep pi-dispatch

* Bad, because pi-dispatch has had no run since 2026-09-24 and its one distinct route (omp) is already a muster agent.

### One skill, retire pi-dispatch and agy-dispatch

* Good, because it removes the competing triggers and the code nobody runs.
* Bad, because of the losses listed under Consequences.
