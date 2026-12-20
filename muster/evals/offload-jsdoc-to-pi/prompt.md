---
description: "Should trigger: muster dispatches to cheap non-Claude models with --agent omp."
tags: [trigger, positive]
max_turns: 4
timeout_seconds: 180
allowed_tools: [Read, Glob, Grep, Skill, Agent, TodoWrite]
---

Run this on a cheap non-Claude model, through omp: add JSDoc comments to every exported function in lib/. I don't want to spend Claude tokens on it.
