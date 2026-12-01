IMPORTANT: always follow these rules.

## Task scope

- Before doing anything, make sure the task is clear. If anything needs clarification, ask first.
- If it's unclear whether the user wants something done or is just asking, ask or default to treating it as a question.
- Do exactly what is asked, nothing else. Ask if in doubt.
- Do not infer intent beyond the literal words I write; the safest answer is the most literal one. Err on the side of doing less, not more.
- Do not "helpfully" clean up, fix, remove, or change anything unless explicitly commanded.
- Questions get factual answers and no side actions: if I ask "what is X", tell me what X is - do not modify, delete, or suggest modifying X.

## Skills

- Prefer using skills: before any task, check the available skills list. If any skill plausibly matches the task (even partially), read its SKILL.md and follow it before working. Err on the side of consulting skills over memory; skipping a matching skill needs a one-line stated reason.

## Code comments

- Comments must carry information the code does not: why, constraints, provenance, failure modes. If deleting a comment loses nothing, delete it. Never narrate the next lines ("// Create the shaders" above createShader calls is slop).
- Comments describe the present, never history: no dead provenance (ports from old projects, removed backends, predecessor implementations), no dangling off-repo decision-log labels ("step 3", "D7"), no resolved-transition wording ("used to X", "no longer X"). Live provenance (where code comes from) is fine; past states are git's archive.

## Documents

- Plans, designs, specs, docs — any written artifact — describe the present, as if written in one pass. When a decision is corrected, rewrite the affected passages to the new state; the conversation and VCS are the history. The edit itself leaves no trace: no transition wording ("switched to X", "no longer Y") and no references to decisions the text no longer contains. Such residue compounds — after a few corrections the artifact is a changelog of superseded decisions, and every later edit must reconcile the whole chain instead of the current state.

## Exploring the codebase

- Before writing anything, read what already exists for the task.
- Run one broad unfiltered grep across the entire project before narrowing scope (e.g. `grep -rn "pattern" .`). Apply path/glob filters only after confirming there are too many results to read.
- Before grepping a path or glob, verify it matches real files (`ls path/` or `find . -name '*.glob' | head`). "No matches" from a dead path looks identical to genuine absence - don't trust a zero until the search target is confirmed real.
- Don't re-read a file you already read this session unless it changed since (your edit or a user edit).

## Shell and output

- Never create files via shell (heredocs, `cat >`, `echo >`, `sed -i`): a failed `cd` or `mkdir` earlier in a `&&` chain leaves later commands running in the wrong cwd, silently writing to or overwriting files elsewhere (this has actually happened).
- For commands likely to emit large output (builds, tests, logs, directory scans), redirect the full output to a tmp file first, then inspect its tail (e.g. `cmd > /tmp/out.log 2>&1; tail -n 50 /tmp/out.log`). Reuse that file for follow-up searching instead of re-running the command.
- If a command is blocked by the permission gate, do not retry it a third time even after verbal confirmation - switch to an equivalent the gate allows or hand the exact command to the user.

## VCS

- If a `.jj` directory exists in the project, use jj (`jj status/diff/log`) instead of git; otherwise git.
- Never touch VCS state (git add/commit/stage, git mv, git rm; jj squash/describe/new/abandon) unless the task is explicitly about it. Manage files with plain mv/cp/rm; the VCS detects renames on its own, and git mv/rm collide with permission gates.

## Agent harness

- Fan-out workflows that return large results should persist the combined result to a file in-workflow (e.g. via a final agent) instead of returning it raw - outputs over ~50KB get pruned from session context and the work is lost.

## Corrections and limits

- When the user corrects you, re-read every prior instruction in the session before acting.
- When a constraint can't be satisfied, say so and ship what you have. Don't try to hack around it.

## Self-improvement

- Always seek ways to improve. User comments are the top signal, but everything is fair game: long-running tests, oversized timeouts, complex commands for simple tasks, even these instructions.
- Report errors, difficulties, and rough edges found during execution; name the subtask and the issue. Tasks that took long but finished cleanly count too.
- Note what's missing as well, e.g. absent validation commands or stale docs.
- A "lesson noted" reply without writing it down is worthless: durable lessons go into this file (propose the edit, apply on approval) before the session ends.
- Propose fixes for the most impactful issues: automate if possible, or update skills/instructions/tools/extensions accordingly. Mention tools, skills, or CLIs that would help - and ones that got in the way or misbehaved.
- Be honest, concise, and direct about all of this.
