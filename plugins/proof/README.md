# proof

Your agent says "done". proof makes sure it is.

Coding agents move fast. proof double-checks their work before it reaches you: pages load, buttons do what they should, screens match the design. If something's off, your agent fixes it first.

## What it does

- **A gate on every reply and every commit.** After each reply that changes files, proof runs the checks listed in your project's `.claude/proof.json` (type check, lint, tests). A failure goes back to the agent to fix. Before every git commit the full checks run, and a failure blocks the commit. If the agent edits `proof.json` to loosen a check, proof stops it and asks you first.
- **Phases, each with its own check.** `/proof:discover` turns an idea into a spec where every requirement says how it's verified, `/proof:design` turns the spec into an HTML mockup, and `/proof:build` implements it with tests first and screens compared against the mockup. `/proof:quick` handles small fixes and `/proof:setup` turns proof on in a project.
- **Memory limits.** Heavy runs and new agents wait while the machine is near its memory ceiling (90% by default), and if it goes over anyway, the newest run the agent started is stopped. Your own apps are never closed.
- **A live dashboard.** `/proof:watch` opens a local page showing every session: what each agent is working on, how far it's got, and the check results.

## Install

You need git and Node.js 20 or later. In a terminal:

```bash
claude plugin marketplace add IfeOlulesi/proof
claude plugin install proof@proof
```

Restart Claude Code, then run `/proof:setup` in your project to write `.claude/proof.json` with the checks it already has.

## What runs on your machine

proof's hooks run Node.js scripts from this folder (`scripts/*.mjs`) at session start, before and after tool calls, when you send a prompt, and when the agent or a subagent stops. They run the check commands you list in `.claude/proof.json`, and nothing else from the network.

## Privacy

proof makes one network call: at most once a day, in the background, it reads the released version number from GitHub (`raw.githubusercontent.com`) to tell you about updates. Nothing is sent. Turn it off with `"updateCheck": false` in `~/.config/proof/machine.json`. The dashboard listens on 127.0.0.1 only. It reads Claude Code's own logs in `~/.claude` to draw the dashboard, and only ever stops processes Claude started. Check results are kept in `~/.config/proof/ledger.jsonl` (names, results and timings, never check output).

## More

Full documentation, configuration and other coding agents: https://github.com/IfeOlulesi/proof

License: MIT (see `LICENSE`).
