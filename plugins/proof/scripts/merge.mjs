// proof — merging a subagent's work in supervisor mode. A fast-forward or auto-committing `git merge`/`git pull`
// lands the subagent's commits without a `git commit` for the gate to check, so red could land unseen. Only
// `git merge --no-ff --no-commit <branch>` is let through: it stages the merged tree, and the `git commit` that
// follows runs the full checks on it like any other commit.
import { spawnSync } from 'node:child_process';
import { shellCode } from './lib.mjs';

// Branches subagents work on: Claude Code's worktree isolation names them worktree-agent-*; proof's own are proof/*.
// Other branches are the user's, merged however they like.
const AGENT_BRANCH = /^(?:[\w.-]+\/)?(?:worktree-agent-[\w.-]+|proof\/[\w./-]+)$/;

// The refusal message for a shell command that merges a subagent branch the ungated way, or null.
export function mergeRefusal(cmd, config) {
  if (!config || config.supervisor === false || typeof cmd !== 'string') return null;   // on by default, as in session-start
  // Merges in the command's code, not in text it only carries (shellCode); their arguments are read from the command.
  const code = shellCode(cmd);
  const re = /(?:^|[\s;&|("'`])git(?:\s+-{1,2}[\w-]+(?:[= ](?!merge\b|pull\b)\S+)?)*\s+(merge|pull)(?![\w-])([^;&|\n]*)/g;
  for (let m; (m = re.exec(code));) {
    const end = m.index + m[0].length, args = cmd.slice(end - m[2].length, end).trim().split(/\s+/).filter(Boolean);
    const branch = args.find(a => !a.startsWith('-') && AGENT_BRANCH.test(a.replace(/^["']|["']$/g, '')));
    if (!branch) continue;
    if (m[1] === 'merge' && args.includes('--no-ff') && args.includes('--no-commit')) continue;
    const name = branch.replace(/^["']|["']$/g, '');
    return `proof: merge refused — \`git ${m[1]} ${short(args.join(' '))}\` would land the subagent's commits on this branch without the commit gate checking the merged result. Run \`git merge --no-ff --no-commit ${name}\`, then \`git commit\` on its own: the full checks run once on the merged tree, and a failure blocks the commit.`;
  }
  return null;
}

// Appended to a blocked commit while a merge is in progress, so the supervisor knows it can back out.
export function mergeAbortNote(root) {
  // Asked of git rather than read from .git/, which is a file inside a worktree.
  return root && spawnSync('git', ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd: root, stdio: 'ignore' }).status === 0
    ? 'This commit finishes a merge. To back out of the merge instead of fixing it here, run `git merge --abort`.'
    : null;
}

function short(s) { return s.length > 80 ? s.slice(0, 77) + '…' : s; }
