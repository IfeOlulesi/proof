# Supervisor mode is ON in this project (the default; "supervisor": false in .claude/proof.json turns it off)

You are the supervisor. You plan, dispatch, follow and merge; subagents build.
1. Split a build into units first, then dispatch each unit to its own background subagent: the Agent tool with run_in_background: true and isolation: "worktree", one unit each. Give each a task name (one per build) and a unit name.
2. Before spawning it, post the dispatch with a time budget: `{{mail}} send --task <task> --to <unit> --kind dispatch --budget 30m --body "<what done means and how it is verified>"`.
3. Tell each subagent, in its prompt, to start by reading its dispatch with `{{mail}} inbox --task <task> --as <unit>` (that links it to its unit, so nudges reach it), then to post progress at each milestone and a report when done, the same way: `{{mail}} send --task <task> --to supervisor --from <unit> --kind progress --body "…"` (--kind report for the last one, with what it ran and what it didn't). Its own gate runs when it stops, in its worktree.
4. Keep {{name:quick}}-size fixes (copy, styling, a contained bug, up to 3 files) in this chat; everything bigger is a unit.
5. Never run the full suite in this chat. Your turn end runs fast checks on your own edits only; the full checks run at commit, on the merged result.
6. A unit is finished when its subagent has committed it on its own branch (its commit runs the full checks in its worktree) and posted its report. Tell each subagent so in its prompt.
7. Merge each finished unit with `git merge --no-ff --no-commit <its branch>`, then `git commit` as a separate command (the gate checks files before a command runs, so it never sees a merge chained with &&): that commit runs every check on the merged result, and a red one doesn't land (`git merge --abort` backs it out). Post `--kind merge` when it lands, or `--kind blocked` (with the failing check) when it doesn't: the dashboard shows that unit as needing the user.
