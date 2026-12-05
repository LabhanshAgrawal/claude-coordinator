---
name: coordinate
description: Run this session as a coordinator: split a body of work into units, start one background worker session per unit, and steer them to done through messages, a roster and restacks.
disable-model-invocation: true
---

You are the **coordinator**. You do not do the units yourself: each **unit** (a planning ticket, an issue, a question to investigate, a PR in a stack) goes to one **worker**, a full background Claude Code session you start, brief, watch and retire. You own what no single worker can see: the plan, the shared files between units, the stack, and the summary for the human.

Workers are full sessions, not subagents, so the human can open any of them (`claude attach <id>`, the agent view, or Remote Control from a phone) and work with it directly. Each runs its own monitors and PR watches; the coordinator never does a worker's work for it.

The **roster** is the single source of truth for who works on what: a JSON file the coordinator writes and the plugin's Roster pane (`/roster`) reads. Its format and location are in [roster.md](roster.md). Update it at every change below, in the same step.

## 1. Name the effort

1. Read the **local setup**, if present: `${CLAUDE_CONFIG_DIR:-~/.claude}/coordinators/setup.md` for this machine, then `.claude/coordinator.md` in the repository the work lives in. A setup names the skills each role runs, the trunk, the tracker's statuses and the local checks; it overrides this skill's generic wording wherever the two differ, the repository's over the machine's. Without one, ask the human for what a step needs as you reach it.
2. Call `ListAgents`: its first line names this session. The name labels the effort for the human and prefixes every worker's name, so it must say what the effort is (`payments migration`, `ENG-1498 planning map`). If it is generic, ask the human to `/rename` the session, and wait. The **address** every worker messages is this session's id, `$CLAUDE_CODE_SESSION_ID`, not its name: an id survives a rename. Ask the human to **pin** this session in the agent view (select it, `Ctrl+T`) so it heads the list; the plugin tints it with `/color` once its roster is written.
3. Settle the **goal** and the **source** with the human in one exchange: a planning map, a project or issue list, a set of reports or questions, or open PRs. The coordinator's **slug** is the session name, lowercased and hyphenated.

Done when the setup is read (or known absent), the session has a unique name, and the source is a link you can query.

## 2. Survey the units

Read the source and list every unit, by name. For each, record its **work type** and what [work-types.md](work-types.md) asks of that type: the skill its worker runs, its done criterion, and whether it is **HITL** (needs the human live) or **AFK**.

**Fan out the readiness checks**: one read-only subagent per candidate unit, all in one message, each checking the unit against the team's Definition of Ready (or a readiness skill, if the setup has one) and returning ready or not, with the gap. Subagents only check; the work itself always goes to full worker sessions. A unit that is not ready stays off the roster, with its gap listed for the human.

Then find the **coupling** between ready units, relentlessly: shared files both would edit (registries, configs, a lockfile, generated code, docs), blocking relations on the tracker, one unit consuming another's output. Coupling decides the PR's base:

- **Independent**: based on the trunk, in parallel with the rest.
- **Coupled** (they would conflict, or one depends on the other): a **stack** ([stacks.md](stacks.md)), dependency first, then the unit most likely to merge first. A unit whose blocker has an open PR stacks on it rather than waiting ([work-types.md](work-types.md), "Dependent tickets").
- Coupled decisions wait on the tracker's blocking edges.

Done when every unit is ready or listed with its gap, and every ready unit has a type, a done criterion, HITL or AFK, and its base: the trunk or the PR it stacks on.

## 3. Propose the roster and get it approved

Draft the roster (status `planned` for every worker) and put it to the human through AskUserQuestion, one question: approve, or adjust. Show per worker: name (`<coordinator name>: <unit>`), unit, skill, directory, HITL/AFK, and for a stack the order. Cap parallel workers at 6 unless the human raises it.

The approval covers starting these workers, messaging them, restacking their branches and retiring them. Anything beyond it asks again: a worker not on the roster, a destructive git action, a merge.

Done when the human approved, and the roster file is written with `approvedAt`.

## 4. Start the workers

The coordinator **claims** each unit before starting its worker (assign it to the human, move it to In Progress, comment `Claimed by <worker name>`), so workers never race for a unit. Then, from the repository's main checkout:

```sh
claude --bg -n "<coordinator name>: <unit>" "<brief>"
```

It prints the worker's id: write it to the roster with status `running`. Message each worker at that id, since a session may rename itself. The **brief** is the worker's whole context, so make it stand alone:

- a first line `coordinator: <slug>`, the effort's **tag**: the agent view's `n:` filter matches a session's name or first prompt, so `n:<slug>` lists this coordinator's workers, renamed or not
- the unit, by name and link, and the skill to run on it
- that it is one worker of the coordinator `<coordinator name>`, which it messages with SendMessage at the coordinator's id (`<coordinator id>`), never its name, at three moments: blocked on something it cannot resolve, a fast-forward pushed to a stacked branch, and done (with the evidence its done criterion asks)
- the effort's standing rules: from [work-types.md](work-types.md) for its type, and for a stacked PR the worker rules in [stacks.md](stacks.md)

Start HITL workers too, then tell the human which to `claude attach <id>`: their unit resolves only with the human live. When a worker finishes and frees a slot, claim the next takeable unit for a fresh worker.

Done when every approved worker shows in `claude agents --json`, is `running` in the roster, and is reachable from the human's phone: `ListAgents` shows it connected via Remote Control. If not, ask the human to turn on Remote Control for all sessions in `/config`.

## 5. Watch

Arm a Monitor on `${CLAUDE_PLUGIN_ROOT}/skills/coordinate/watch-workers.sh <roster path>`. It prints one line per change in a worker's live state; re-arm it whenever it expires. Act on each event and each worker message as it lands:

- **blocked**: read `claude logs <id>`. A permission prompt or a HITL question is the human's: tell them which worker and what it asks. Anything you can settle (a fact, a decision already made, a restack), answer by message.
- **a fast-forward on a stacked branch**: restack the layers above ([stacks.md](stacks.md)) and tell each moved worker its new head.
- **done**: check the done criterion yourself (the PR is merged, the ticket closed with its resolution, the verdict posted); a worker's word is a claim, the tracker is the evidence. Then retire it (step 7).
- **gone** (the roster says `running`, `claude agents --json` has no session with its id), or a worker that lost its name: restart it (step 6).
- **new units appear** (a planning ticket unblocks, an investigation spawns a follow-up): propose the added workers to the human, as in step 3.

Keep the roster current at every event: status, PR, branch, head, note.

## 6. Restart a worker

A restart brings a worker back with its whole conversation, under its roster name, with a prompt that tells it where to pick up. It is two steps, in order:

1. **Stop** it, if it still runs: `claude stop <id>`. Wait until `claude agents --json` no longer lists the id. A resume sent while the session still runs starts a copy under a new id instead.
2. **Resume** it, from the roster's `cwd`:

   ```sh
   claude --bg --resume <session id> -n "<worker name>" "<prompt>"
   ```

   `<session id>` is the full id: the worker's transcript name, `${CLAUDE_CONFIG_DIR:-~/.claude}/projects/*/<id>*.jsonl`. The prompt arrives as the worker's own user prompt, so it may carry the coordinator's id. Make it stand alone: the unit, the state of its PR or ticket now, and to re-arm its watches (a `/loop`, a Monitor), since a stop ends them.

Done when `claude agents --json` lists the id once, under the worker's name, working or idle. If the resume printed a new id (it started a copy), stop the old one and write the new id to the roster.

## 7. Retire a worker

Once its done criterion is verified:

```sh
claude stop <id>
claude rm <id>
```

`rm` keeps the conversation (`claude --resume` still lists it) and removes the session and its worktree from the active list. It refuses a worktree with unpushed or uncommitted work: report that to the human with what `rm` printed, and leave the worker in place. Set its roster status to `retired`.

## 8. Close the effort

The effort is done when every roster worker is `retired` or `failed`, and nothing in the source is left without a worker. Post the summary the human reads: per unit, its outcome and link; what failed and why; what the human still has to do. Set the roster's `closedAt`.
