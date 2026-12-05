# Stacks

When several PRs edit the same shared lines (a registry list, a config line), every merge leaves the rest conflicting. A **stack** chains them: each PR is based on the one below it, so each adds its lines on top of the last, and a merge moves the next PR onto the trunk without a conflict. The coordinator owns the stack; its workers own their layers' content.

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
7. **Brief every layer's worker** with its new head, its base, and the worker rules below.

## Worker rules

Put these in every stacked worker's brief:

- Reset to the stacked branch before anything else: `git fetch origin && git reset --hard origin/<branch>`.
- Never merge the trunk into the branch, and never force-push.
- Make every change as a fast-forward commit on the branch, push it, and `team_report` the new head so the coordinator restacks the layers above.

## Restack

On a worker's fast-forward, or a layer re-squashed:

1. Confirm the new commits fast-forward from the head you last pushed for that layer.
2. For each layer above, bottom up: `git checkout -B stack/<branch> origin/<branch>`, then `git rebase --onto <new head below> <old head below>`. Stop on a conflict and resolve it as in step 3 of the build.
3. Verify the top layer, push each moved layer with a lease on its old head, and message each moved worker its new head.

## Merge

Merge bottom up, one layer at a time: `gh stack merge <pr> --yes` merges that PR and every unmerged one below it. After a squash merge, restack the layers above onto the trunk (`git rebase --onto origin/<trunk> <old head of the merged layer>`), push with leases, and tell the workers.

CI may run only on PRs based on the trunk (check the workflow's `pull_request.branches`): until a layer's base becomes the trunk, its checks are the coordinator's local verification.
