---
status: accepted
date: 2026-10-19
decision-makers: musingfox
---

# muster workers start with the user's installed dependencies, copied by clonefile

## Context and Problem Statement

A muster worker's clone (see [ADR-0001](0001-muster-drives-unattended-claude-workers-over-acp.md)) has no `node_modules`: muster runs no install, so a worker that needs dependencies installs them inside the sandbox from a cold run-directory cache, every run. That costs time and disk on every dispatch. The question was how to give workers the dependencies the user already installed without running third-party code in muster itself and without letting a worker's writes reach the user's copy.

This ADR records the decision as delivered in commit e17edf9 (2026-10-19).

## Decision Drivers

* muster must not run third-party code (lifecycle scripts) itself, inside or outside the sandbox, nor own seed rebuilds and locking.
* A worker is assumed possibly injected, so it must not be able to plant files that a later worker or the user would trust.
* The worker's writes must never reach the user's installed copy.
* A run must show whether its worker had dependencies, without reading the event log.

## Considered Options

* Copy the user's installed dependency directories into the clone with one APFS `clonefile(2)` call per directory.
* Copy per file with `cp -c -R`.
* A muster-built seed (clone plus its own install), copied per run.
* Reuse a worker's clone across sessions.
* A shared writable cache or `$HOME`, as openab does.
* Keep a cold install per run, as before.

## Decision Outcome

Chosen option: "one `clonefile(2)` call per dependency directory from the user's own checkout", because it is the cheapest copy that is isolated by copy-on-write rather than by trust, and muster still runs no third-party code. muster copies the dependency directories the user already installed in the source checkout into the worker's clone when the lockfile next to them matches the base commit.

### What is copied

For each lockfile (`bun.lock`, `bun.lockb`, `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`) tracked at the base commit, muster copies `<dir>/node_modules` from the source checkout into `<clone>/<dir>/node_modules` when both hold: the source's working-tree lockfile hashes to the same blob as the base commit's (`git hash-object` against `git rev-parse <base>:<path>`), and the source's `node_modules` there is a real directory, not a symlink. Any other case copies nothing for that directory, exactly as before.

### How it is copied

One `clonefile(src, dst, 0)` from libSystem per `node_modules` directory, called through Bun FFI, after the clone is switched to its branch and before the worker session starts. When `clonefile` fails (another volume, a non-APFS volume, not macOS), muster copies nothing for that directory and records why. It never falls back to a slow copy.

Per-file `cp -c -R` lost on measurement: on a 1.5 GB `node_modules` (43.7k files) it took 7.4 s against 0.63 s for one `clonefile(2)` on the directory (`git show prototype/muster-seed-clone:verdict.md`, Q3, commit 8dfdb50).

### The result is visible

The run records each directory's outcome (copied, lockfile differs, no `node_modules`, clonefile error) in the run directory. `status` prints a `deps=` field with how many directories were copied out of how many directories hold a tracked lockfile. Two lockfiles in one directory count once, because the second `clonefile` into the same destination would fail. The coordinator can therefore tell a worker without dependencies from one with them without reading the event log.

### Isolation holds by copy-on-write, not by trust

A write to a cloned file allocates new blocks, so the user's `node_modules` is unchanged. The prototype changed, deleted and added files in a copy's `node_modules` and left the source tree hash unchanged (same verdict, Q2). The fence of ADR-0001 is unchanged: Bash writes stay confined to the clone, and an Edit or Write whose realpath leaves the clone still asks.

### Lockfile drift is not repaired

When the lockfiles differ, muster copies nothing rather than installing in the copy, because an install over an older tree left removed packages and a stale `.bin` link behind (same verdict, Q5). The install itself was cheap (0.1-0.9 s and 3-163 MB in the copy against 3-9 s and 0.25-2.1 GB for a seed rebuild), but the result was not equivalent to a fresh install.

### Acceptance runs on the real adapter

The end-to-end test dispatches onto a repo with a lockfile and installed `node_modules`. The worker runs a command that imports a dependency, then writes into, deletes from, and truncates a hardlinked file under its copied `node_modules`. The source `node_modules` tree hash is the same before and after.

### Consequences

* Good, because a worker starts with the user's installed dependencies in about the cost of one syscall per directory, and disk use per run falls to the blocks the worker actually writes (the seed prototype measured 253 MB down to 1.3 MB and 2.1 GB down to 22 MB per run).
* Good, because muster runs no third-party code and owns no seed, cache or lock.
* Bad, because the copy works only on APFS within one volume; elsewhere a worker still installs cold.
* Bad, because a lockfile drift between the working tree and the base commit silently yields no dependencies (visible only through `deps=` and the run record).
* Bad, because only bun was measured.

### Confirmation

The acceptance test above, which checks the source tree hash before and after a worker tampers with the copy. If it fails, the copy is not isolated and this decision is withdrawn.

## Pros and Cons of the Options

### One `clonefile(2)` per dependency directory

* Good, because it was 0.63 s on a 1.5 GB tree and is copy-on-write.
* Good, because it needs no install and no third-party code in muster.
* Bad, because it is macOS and APFS only.

### Per-file `cp -c -R`

* Bad, because it took 7.4 s on 43.7k files; on the large repo this left almost no gain (9.81 s down to 9.30 s). This lost.

### A muster-built seed with its own install

* Bad, because muster would then run lifecycle scripts itself, inside or outside the sandbox, and would own seed rebuilds and locking. This lost. The prototype did show its isolation and usability were green on both test repos.

### Reusing a worker's clone across sessions

* Bad, because an injected worker could plant files for the next one. This lost.

### A shared writable cache or `$HOME`, as openab does

* Bad, for the same reason: a worker could plant files for the next. This lost.

### `git clone --shared` and git worktrees as the clone itself

* Bad, and lost earlier, in ADR-0001: the first breaks after the source runs gc, the second shares a writable `.git`.

### Cold install per run

* Bad, because it repeats the install in the sandbox every run. It stays the fallback whenever the copy does not apply.

## What is deliberately left open

* **Gitignored build artifacts other than `node_modules`**, such as a native addon built at install time. oh-my-pi's tests needed one copied in by hand (the seed-clone verdict, Surprises). Copying them needs a per-repo list, which waits until a real repo asks for it.
* **A seed for the git clone itself.** The `--no-hardlinks` clone still copies every object on each run. A seed checkout cloned with `clonefile(2)` cut a run to about 2.6 s on the large repo (sum of medians, not one end-to-end run). It is added only if clone time is shown to matter.
* **Package managers other than bun.** Only bun was measured. npm, yarn and pnpm lockfiles are matched by the rule above, but a pnpm store whose symlinks point outside the directory was not tested.

## What would overturn this

* `clonefile(2)` on a directory preserves hardlinks to the source's inodes, so a write in the copy changes the user's file. The prototype only tampered a hardlink inside a per-file copy, and its second seed had no hardlinks. The acceptance test checks this; if it fails, the copy is not isolated.
* A copied `node_modules` contains absolute paths into the source checkout that the worker then follows. The prototype found none in bun's hoisted layout (same verdict, Q1: no absolute symlinks, no file containing the seed path, and the same test results as a fresh clone and install); a layout that has them reopens the design.

## More Information

* Evidence: local branch `prototype/muster-seed-clone`, never merged or pushed. Read it with `git show prototype/muster-seed-clone:verdict.md`. It measured two repos: cc-plugins (small; muster itself has no dependencies, so the lockfile directories were `viz/` and `games/relay/`) and oh-my-pi (1.5 GB `node_modules`, bun with a hoisted linker and patched dependencies), all on one APFS volume with bun 1.4.0.
* Builds on [ADR-0001](0001-muster-drives-unattended-claude-workers-over-acp.md) and leaves its fence unchanged.
