# claude-coordinator

Run one Claude Code session as a **coordinator** of many full background sessions. The coordinator splits a body of work into units (planning tickets, issues, investigations, PRs in a stack), starts one worker session per unit, briefs and steers them by message, stacks PRs that would conflict, and retires each worker when its unit is done. A **Roster** pane shows only that coordinator's workers and their live state.

Workers are real sessions, not subagents: each shows in `claude agents`, runs its own monitors and PR watches, and can be opened directly with `claude attach`, or from your phone through Remote Control.

## Install

```
/plugin install coordinator --marketplace LabhanshAgrawal/claude-coordinator
```

Answer `y` to add the marketplace, then pick the user scope.

## Use

- `/coordinator:coordinate <goal and source>` starts a coordinator in the current session: it names the effort, checks which units are ready, proposes a roster for you to approve once, then starts workers, watches them, builds and merges stacks of dependent PRs (the workers restack their own layers), and retires finished workers.

## Teams

The plugin keeps each team's relationships in its roster and gives every member tools for them, offered by role:

| Tool | Who | What |
| --- | --- | --- |
| `team_create` | a session on no team | makes it the coordinator of a new team |
| `team_list` | everyone | the team, its workers' state, and decisions waiting on you |
| `team_message` | everyone | a short message to "coordinator" or a teammate, routed by the roster at send time |
| `team_report` | workers | working, blocked, review (the PR waits on people, with a handoff) or done, recorded in the roster and sent to the coordinator |
| `team_note` | coordinator | the plan note, and decisions for you |
| `team_start`, `team_restart`, `team_retire` | coordinator | start a worker on a model and effort (or a follow-up that takes over a retired worker's PRs), restart (respawn under the same id) and retire workers |
| `team_promote` | coordinator | hands the role to a worker, with a handover of the roster, plan, decisions and messages |

**Channels.** Every team has `#team`. Any member can `channel_create` a side channel for related work and `channel_add` teammates, who are told its description and how many earlier posts it has; `channel_leave` leaves one, and only the coordinator can `channel_archive`. Every coordinator on the machine is in `#coordinators`, for cross-team issues; workers reach other teams through their coordinator. A `channel_post` is kept in the channel and pushed to every other member. The Roster pane has a tab per channel and one for direct messages, and you can post to a channel from it.

Each member's system prompt names its team, role and tools. Workers can't start, stop or remove sessions, run `gh stack`, push any branch but their own, or force-push without a lease. Messages are sent only when needed and stay under 500 characters; a task done as asked is answered "Done.", with more only when something differed or went wrong.
- **PR watch.** The coordinator's session reads every team PR once a minute and sends each worker one `[pr watch]` message when its PRs change: reviews, comments (not its own, nor deploy bots'), failing checks, conflicts, merges, a base that moved. Workers keep no PR watch of their own. When GitHub rebases a worker's branch (a stack layer below merged), the worker's plugin resets its clean checkout to origin, or replays its unpushed commits and pushes them, and sends a `[branch sync]` message only when it can't.
- `/roster` opens the Roster pane: in a coordinator session, its own workers; elsewhere, every open coordinator. It refreshes every 15 seconds. The Roster tab shows the work in flight: active workers and their open PRs; a Done tab lists retired and failed workers and the merged and closed PRs. Each member has a color there: the coordinator purple, workers spread over seven others so neighbours differ. Rows, conversations and senders are drawn in it, and channels and DMs group each sender's run of messages under its colored name.
- In the agent view (`claude agents`), every session of a team wears the team's color (the plugin runs `/color` in each; a new team takes the color the open teams wear least), and the pinned one on top is its coordinator. And `n:<coordinator slug>` lists its workers: each brief opens with `coordinator: <slug>`. Pin the coordinator with `Ctrl+T` to keep it at the top.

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
| Stacked PRs | owns its layer; rebases it only when told its base moved | builds the stack, settles stuck conflicts, merges bottom up |

The skill is in [`skills/coordinate/`](skills/coordinate): the steps in `SKILL.md`, the roster format in `roster.md`, per-type rules in `work-types.md`, and the stack procedure in `stacks.md`.

## Requirements

- Claude Code with background sessions (`claude --bg`, `claude agents`) and cross-session messaging.
- `jq` and `gh` on the PATH. For grouping a stack on GitHub, the `gh-stack` extension (`gh extension install github/gh-stack`).
- Remote Control on for all sessions (`/config`) to reach workers from your phone.

## License

MIT
