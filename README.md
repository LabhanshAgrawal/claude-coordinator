# claude-coordinator

Run one Claude Code session as a **coordinator** of many full background sessions. The coordinator splits a body of work into units (planning tickets, issues, investigations, PRs in a stack), starts one worker session per unit, briefs and steers them by message, stacks PRs that would conflict, and retires each worker when its unit is done. A **Roster** pane shows only that coordinator's workers and their live state.

Workers are real sessions, not subagents: each shows in `claude agents`, runs its own monitors and PR watches, and can be opened directly with `claude attach`, or from your phone through Remote Control.

## Install

```
/plugin install coordinator --marketplace LabhanshAgrawal/claude-coordinator
```

Answer `y` to add the marketplace, then pick the user scope.

## Use

- `/coordinator:coordinate <goal and source>` starts a coordinator in the current session: it names the effort, checks which units are ready, proposes a roster for you to approve once, then starts workers with `claude --bg`, watches them, restacks dependent PRs, and retires finished workers with `claude stop` and `claude rm`.
- `/roster` opens the Roster pane: in a coordinator session, its own workers; elsewhere, every open coordinator. It refreshes every 15 seconds.
- In the agent view (`claude agents`), a coordinator is tinted purple (the plugin runs `/color` in it), and `n:<coordinator slug>` lists its workers: each brief opens with `coordinator: <slug>`. Pin the coordinator with `Ctrl+T` to keep it at the top.

## Local setup

The skill is generic. Tell it your team's specifics in a setup file it reads first:

- `~/.claude/coordinators/setup.md` for your machine (under `$CLAUDE_CONFIG_DIR` if you set one)
- `.claude/coordinator.md` in a repository, which wins over the machine's

Name in it the skill each role runs (planning ticket, implement an issue, readiness check, triage, research, stacking), the trunk branch, your tracker's done states and how to claim a ticket, where checkouts and worktrees live, and the checks to run on a stack layer when CI only runs against the trunk. Rules every session already follows belong in `CLAUDE.md`, not here.

## What it covers

| Work | Each worker | The coordinator |
| --- | --- | --- |
| Planning map tickets | resolves one ticket | queries the frontier, claims tickets, proposes new workers as tickets unblock |
| Issues to PRs | implements one issue to a green PR | checks readiness, finds coupled issues, stacks or sequences them |
| Investigations | triages a report or researches a question | collects verdicts and follow-ups |
| Stacked PRs | owns its layer's content | builds, restacks and merges the stack bottom up |

The skill is in [`skills/coordinate/`](skills/coordinate): the steps in `SKILL.md`, the roster format in `roster.md`, per-type rules in `work-types.md`, and the stack procedure in `stacks.md`.

## Requirements

- Claude Code with background sessions (`claude --bg`, `claude agents`) and cross-session messaging.
- `jq` and `gh` on the PATH. For grouping a stack on GitHub, the `gh-stack` extension (`gh extension install github/gh-stack`).
- Remote Control on for all sessions (`/config`) to reach workers from your phone.

## License

MIT
