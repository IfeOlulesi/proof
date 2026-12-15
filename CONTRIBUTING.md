# Contributing to proof

Thanks for helping. proof stays small on purpose, so here is what fits in this repo and what's better shipped on its own.

## What we accept

- **Bug fixes.** Include a test in `tests/` that fails without the fix.
- **Agent adapters.** Support for another coding agent, or fixes to an existing one, in `plugins/proof/scripts/agents/`. Say in the pull request whether you tested it live or built it from the agent's docs; the README labels each agent that way.
- **Check presets.** Better defaults for `/proof:setup` to find a project's type check, lint and test commands.
- **Docs.** Corrections and clearer wording in the README, `plugins/proof/docs/` and the skills.

## What we don't accept into core

New phases or new skills. proof's core is the gate and the discover, design and build phases. If you've built a phase or skill on top of proof, ship it as its own plugin, then open an issue and we'll link it from the README.

## Before a large change

Open an issue first and describe what you want to change and why. Anything bigger than a contained fix (a new adapter, a change to the gate, a new config option) should be agreed there before you write the code, so no one's work is wasted.

## Working on proof

```bash
git clone https://github.com/IfeOlulesi/proof.git
claude plugin marketplace add ./proof
claude plugin install proof@proof
bash tests/run.sh
```

Edits take effect at the next session or after `/reload-plugins`. The tests run in throwaway repos and a throwaway home folder, and run in CI on Linux and macOS; they must pass before a pull request is merged. If you change the dashboard, update [`docs/dashboard-spec.md`](plugins/proof/docs/dashboard-spec.md).

This repo runs proof on itself, so its own gate checks your work as you go.

## License

By contributing, you agree your contribution is licensed under the [MIT License](LICENSE).
