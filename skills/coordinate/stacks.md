# Stacks

When several PRs edit the same shared lines (a registry list, a config line), every merge leaves the rest conflicting. A **stack** chains them: each PR is based on the one below it, so each adds its lines on top of the last, and a merge moves the next PR onto the trunk without a conflict. The coordinator builds the stack and merges it; each worker keeps its own layer on the one below, and the stack's workers talk in the stack's channel.

## Build the stack

1. **Order** the layers, bottom first: the approved and ready PRs, then the rest; a PR another depends on sits below it. Record each PR's current head (`git rev-parse origin/<branch>`) before touching anything: those are the push leases.
2. **Reshape the shared lines** in the bottom layer so each later layer appends: one entry per line, at the end, rather than edits in the middle of one long line.
3. **Squash each layer onto the one below**, bottom up, in a coordinator worktree with local `stack/<branch>` names (the workers' own checkouts hold the real branch names):
   - `squash=$(git commit-tree "origin/<branch>^{tree}" -p "$(git merge-base origin/<trunk> origin/<branch>)" -m "<PR title>")`
   - `git checkout -B stack/<branch> <layer below>` then `git cherry-pick $squash`
   - Resolve the shared lines by taking the layer below's version and appending this layer's entries. Resolve any other conflict on its merits, reading both sides: what the PR intended, and what the trunk changed since.
4. **Verify each layer** before the next: the repo's codegen, typecheck and the lint that reads the shared lines; on the top layer, the full test suite and lint. A check can rewrite tracked files (`next-env.d.ts`): commit only the files you changed, never `git commit -a` after a check.
5. **Push** each layer with a lease on the head recorded in step 1: `git push --force-with-lease=<branch>:<old head> origin stack/<branch>:<branch>`. A rejected lease means a worker pushed: fetch, read what it added, and rebuild that layer from its new head.
6. **Retarget** each PR's base to the layer below: `gh pr edit <pr> --base <layer below>`. Then group them on GitHub by PR number, bottom first: `gh stack link --base <trunk> <pr> <pr> ...`. Pass PR numbers, never branch names: link pushes branch-name arguments from the local checkout. A PR already in another GitHub stack refuses a base change until `gh stack unstack <stack number>`.
7. **Open the stack's channel**: `channel_create` `stack-<name>` with the layers in its description, bottom first (`#412 refunds ← #413 receipts ← #415 ledger`), and `channel_add` each layer's worker.
8. **Brief every layer's worker** with its new head, its base, the layers below and above it, the channel, and the worker rules below. From here on the workers restack; you watch the channel.

## Worker rules

Put these in every stacked worker's brief:

- Reset to the stacked branch before anything else: `git fetch origin && git reset --hard origin/<branch>`.
- Never merge the trunk into the branch. Push only your own branch, with `--force-with-lease`, never a bare force.
- After every push, post your new head in the stack's channel, one line: `<branch> <new head>`. Nothing more is needed: the layer above rebases.
- When the layer below posts a new head, restack yours (below), then post your own.
- On a conflict you can't settle from both sides' intent, `team_report` blocked; the coordinator decides.

## Restack

Each worker restacks its own layer when the one below moves, so a change ripples up the stack one layer at a time:

1. `git fetch origin`, then `git rebase --onto <new head below> <old head below>`: the old head is the one your branch was last built on.
2. Resolve a conflict as in step 3 of the build, and run the checks step 4 names.
3. `git push --force-with-lease origin <branch>`, then post `<branch> <new head>` in the stack's channel.

The coordinator watches the channel. A layer that hasn't posted after the one below moved is stuck: read its log (`claude logs <id>`), then nudge it or settle its conflict.

## Merge

Merge bottom up, one layer at a time: `gh stack merge <pr> --yes` merges that PR and every unmerged one below it. After a squash merge, retarget the next PR to the trunk (`gh pr edit <pr> --base <trunk>`) and post in the stack's channel: `merged <branch>; rebase onto <trunk>`. The layer above rebases with `git rebase --onto origin/<trunk> <old head of the merged layer>`, and the rest follow as in Restack. Archive the channel once the last layer merges.

CI may run only on PRs based on the trunk (check the workflow's `pull_request.branches`): until a layer's base becomes the trunk, its checks are its worker's local verification.
