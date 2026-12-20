# Work types

What each kind of unit asks of its worker and of the coordinator. A unit's done criterion is checked on the tracker or GitHub by the coordinator, never taken from the worker's report alone.

The skills named below are the ones a worker runs. Use your setup's own: an implement-to-PR skill, a planning-map skill, a triage or research skill. Where you have none, brief the worker with the steps instead.

## Planning ticket (`wayfinder`)

- **Unit**: one ticket on the frontier of a planning map (a parent issue whose child tickets are decisions): open, unblocked, unassigned.
- **Worker runs**: the planning skill on that one ticket. One ticket per worker.
- **Mode**: from the ticket's type. Research is AFK. Grilling (a live Q&A) and prototyping are HITL: the human attaches to that worker. A task is AFK when the agent can do it alone, else HITL.
- **Done**: the ticket is closed with a resolution comment, and the map records the decision.
- **Coordinator**: after each closed ticket, query the frontier again. Newly unblocked tickets are new units: propose their workers to the human. Never start two workers on one ticket.

## Issue to PR (`pr`)

- **Unit**: one issue that ships code and can merge on its own.
- **Worker runs**: the implement skill, which takes it to a green PR in its own worktree.
- **Mode**: AFK, until a PR comment needs a human decision.
- **Model**: your choice, stated in the brief: `sonnet` for mechanical work, `opus` where it needs design judgment; `medium` effort.
- **Done**: the PR is merged. The worker leaves once its PR is open, green and bot-reviewed, with a handoff (`team_report` review); a follow-up worker takes up each later review comment, failing check or conflict.
- **Coordinator**: before starting, check pairs of issues for shared files (registries, configs, lockfiles, generated code). Two issues that would edit the same lines are coupled: stack them ([stacks.md](stacks.md)) or run them one after the other.

## Dependent tickets

Issues and code tickets with blocking edges between them. A ticket need not wait for its blockers to be done: it can build on a blocker's open PR, and the PRs form a stack.

- **Takeable**: decision tickets (grilling, research, prototype) always, whatever blocks them. A code ticket when every open blocker is done (merged or cancelled) or has an open PR. When two or more blockers have open PRs, take it only if those PRs already form one stack, and build on its top. A blocker with no PR makes the ticket untakeable.
- **Order** among takeable tickets: unblocked first, then fewest open blockers, then higher priority, then map order.
- **Claim**: the coordinator claims for its worker (assignee, In Progress, `Claimed by <worker name>`); a worker never picks its own ticket.
- **Stack on the blocker**: branch from the blocker's PR head, open the PR with that branch as its base, and say so in the body: `Stacked on #<pr> (<ticket>). Merge after it.` A second blocker's PR outside that base is `Also needs #<pr>`.
- **Never** merge a PR, nor close a ticket while any blocker is open: the human closes tickets in dependency order.
- **Stop** when the ticket needs a blocker's unmade decision or code that is in no PR: comment on the ticket, unassign it, and `team_report` it blocked.
- **Coordinator**: knows the edges, so it starts a ticket's worker only once the ticket is takeable, tells each worker which PR to build on, builds the stack and merges it; the workers restack themselves when a lower PR changes or merges ([stacks.md](stacks.md)).

## Investigation (`investigation`)

- **Unit**: one report or question.
- **Worker runs**: the triage skill for a reported problem, the research skill for a question of fact.
- **Mode**: AFK.
- **Done**: the investigation comment with its verdict is posted (triage), or the findings document exists (research).
- **Coordinator**: collect each verdict into the effort's summary, and turn each follow-up the verdicts name into a proposed unit.

## Stacked PR (`stack`)

- **Unit**: one PR in a stack of dependent PRs.
- **Worker runs**: whatever produced the PR, or the PR's existing session, re-briefed.
- **Mode**: AFK.
- **Done**: the PR is merged.
- **Coordinator**: owns the stack's shape, its channel, the shared-file conflicts a worker can't settle, and the merges; each worker restacks its own layer. [stacks.md](stacks.md) holds the procedure and the worker rules.
