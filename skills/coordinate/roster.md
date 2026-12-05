# Roster

The roster is the coordinator's record of its workers, and the contract with the plugin's Roster pane (`/roster`), which reads it. One file per coordinator:

```
${CLAUDE_CONFIG_DIR:-~/.claude}/coordinators/<slug>/roster.json
```

`<slug>` is the coordinator's session name, lowercased and hyphenated. Write the whole file at each change (read, modify, write), and keep it valid JSON: the pane skips a file it cannot parse.

```json
{
  "version": 1,
  "coordinator": {
    "name": "payments migration",
    "sessionId": "0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b",
    "goal": "Move checkout onto the new payments service",
    "source": "https://linear.app/acme/issue/ENG-1400"
  },
  "approvedAt": "2026-12-05T10:12:00Z",
  "closedAt": null,
  "workers": [
    {
      "name": "payments migration: ENG-1401 refunds",
      "id": "08e480c2",
      "unit": { "title": "ENG-1401 refunds", "url": "https://linear.app/acme/issue/ENG-1401" },
      "type": "stack",
      "mode": "AFK",
      "skill": "/implement ENG-1401",
      "cwd": "/Users/you/code/web",
      "branch": "feat/refunds",
      "base": "main",
      "head": "b914d069c",
      "pr": 412,
      "repo": "acme/web",
      "status": "running",
      "note": "needs re-approval"
    }
  ]
}
```

- `coordinator.sessionId`: `$CLAUDE_CODE_SESSION_ID` in the coordinator's shell. The pane uses it to show this coordinator's roster in its own session, and workers message the coordinator at it.
- `type`: `wayfinder`, `pr`, `investigation`, or `stack` (a PR in a stack; `base` then names the layer below).
- `mode`: `AFK` or `HITL`.
- `id`: what `claude --bg` printed; the key `claude agents --json`, `attach`, `logs`, `stop` and `rm` take. For an interactive session, the first 8 characters of its session id.
- `status`: `planned` (on the approved roster, not started), `running`, `done` (criterion met, not yet retired), `retired`, or `failed`. Live state (working, blocked, idle) is not stored: the pane and `watch-workers.sh` read it from `claude agents --json`.
- `branch`, `base`, `head`, `pr`, `repo`, `note`: optional; fill what the unit has.
