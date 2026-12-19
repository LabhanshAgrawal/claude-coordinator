# Roster

The roster is a team's record of its coordinator and workers, the relationships the plugin routes messages and checks roles by, and what its Roster pane (`/roster`) draws. One file per team:

```
${CLAUDE_CONFIG_DIR:-~/.claude}/coordinators/<slug>/roster.json
```

`<slug>` is the team's name, lowercased and hyphenated. Only the plugin's `team_*` tools write it, each change a compare-and-swap so two sessions never clobber each other; read it, never edit it. Messages sent with `team_message` are kept one per file beside it, in `dms/`.

```json
{
  "version": 2,
  "team": "payments migration",
  "color": "blue",
  "coordinator": {
    "name": "payments migration: coordinator",
    "sessionId": "0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b",
    "goal": "Move checkout onto the new payments service",
    "source": "https://linear.app/acme/issue/ENG-1400"
  },
  "approvedAt": "2026-12-05T10:12:00Z",
  "closedAt": null,
  "plan": "Refunds first; receipts stack on it.",
  "decisions": [
    { "id": "dmi4x2k", "text": "Approve a $30 CodeRabbit review of #413?", "askedAt": "2026-12-05T12:00:00Z", "askedBy": "payments migration: coordinator" }
  ],
  "workers": [
    {
      "name": "payments migration: refunds",
      "id": "08e480c2",
      "sessionId": "08e480c2-4b5a-6978-8a9b-0c1d2e3f4a5b",
      "unit": { "title": "ENG-1401 refunds", "url": "https://linear.app/acme/issue/ENG-1401" },
      "type": "stack",
      "mode": "AFK",
      "cwd": "/Users/you/code/web",
      "host": "local",
      "branch": "feat/refunds",
      "base": "main",
      "head": "b914d069c",
      "pr": 412,
      "status": "running",
      "note": "CI green, waiting on review",
      "evidence": ""
    }
  ]
}
```

- `team`: the team's name. It starts every member's session name: the coordinator is `<team>: coordinator`, a worker `<team>: <unit>`; each session renames itself to its roster name as a turn ends. Rosters before 0.7 have none, and their coordinator's name stands in.
- `color`: the team's color, chosen at `team_create` as the one the open teams wear least. Every member's session takes it with `/color`, so a team reads as one group in the agent view; the coordinator is the pinned one.
- `coordinator.sessionId`: the coordinator's session. `team_promote` replaces it, and "coordinator" in `team_message` resolves to it at send time.
- `id`: the short id `claude --bg` printed, the first 8 characters of `sessionId`; the key `claude agents --json`, `attach`, `logs`, `stop` and `rm` take. `sessionId` is filled when the worker first runs under the plugin.
- `type`: `wayfinder`, `pr`, `investigation`, or `stack` (a PR in a stack; `base` then names the layer below). `mode`: `AFK` or `HITL`.
- `status`: `planned` (on the roster, not started), `running`, `blocked`, `review` (its PR waits on people; handoff written), `done` (criterion claimed, not yet retired), `retired`, or `failed`. Workers set `running`, `blocked`, `review` and `done` with `team_report`. Live state (working, idle, waiting) is not stored: the pane and `watch-workers.sh` read it from `claude agents --json`.
- `branch`: the one branch the worker may push; the plugin refuses its pushes to any other.
- `prs`: every PR the worker owns (`pr` is the first, from 0.4). The pane shows each in the worker's row, colored by its state on GitHub (open, merged, closed), and draws the team's PRs as a stack under the list. `repo` names their repository.
- `note`: what the worker is doing or waiting on, written to fit in 60 characters, with no PR numbers or stack position: the pane shows those.
- `model` and `effort`: what its session runs on, set by `team_start` and kept by `team_restart`.
- `handoff`: what a follow-up needs, written with `team_report` review: what changed, decisions made, open risks, what a reviewer may ask. `takenOverBy` names the follow-up that took up a retired worker's PRs; its `prs` move to that follow-up.
- `plan` and `decisions`: the coordinator's (`team_note`); what a successor reads on `team_promote`.
- `host`: only `local` for now.
- Version 1 rosters (written by hand before 0.4) read the same; the first tool write upgrades them.
