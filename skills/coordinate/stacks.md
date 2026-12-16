# Stacks

When several PRs edit the same shared lines (a registry list, a config line), every merge leaves the rest conflicting. A **stack** chains them: each PR is based on the one below it, so each adds its lines on top of the last, and a merge moves the next PR onto the trunk without a conflict. The coordinator builds the stack and merges it; GitHub and the plugin keep the layers in step, and each worker rebases its own layer only when told its base moved.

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
7. **Brief every layer's worker** with its new head, its base, the layers below and above it, and the worker rules below. From here on the plugin keeps the layers in step, and you hear only of what it can't settle.

## Worker rules

Put these in every stacked worker's brief:

- Reset to the stacked branch before anything else: `git fetch origin && git reset --hard origin/<branch>`.
- Bring the base into the branch only with `gh pr update-branch <number>`, never a local merge or rebase and push: that push dismisses the PR's reviews. Push your own branch only, with a plain push for new commits.
- When `gh pr update-branch` refuses on a conflict, `team_report` blocked with the conflicting files; the coordinator asks the human how to proceed.
- Post nothing about rebases or pushes: the plugin and GitHub keep the stack in step, and teammates hear of a move from the PR watch.
- On a conflict you can't settle from both sides' intent, `team_report` blocked; the coordinator decides.

## Restack

Nobody announces a restack. The plugin's PR watch sees each layer move, and each worker's plugin keeps its checkout in step:

- **A layer below merges.** GitHub retargets the next PR and rebases the layers above. Each worker's plugin then resets its clean checkout to origin. If the worker has unpushed commits, the plugin replays them onto the new head and pushes them with a plain push. The worker hears of it only when it can't: uncommitted changes, or its commits conflict.
- **A layer below gets new commits.** GitHub moves nothing, so the PR watch tells the worker above "its base moved". That worker runs `gh pr update-branch <number>`, so GitHub merges the base in and the PR keeps its reviews, and its plugin then resets its clean checkout to the new head. On a conflict it reports blocked, and the coordinator asks the human. Its update reaches the layer above the same way.

A layer that stays behind is stuck: read its log (`claude logs <id>`), then nudge it or settle its conflict.

## Merge

Merge bottom up, one layer at a time: `gh stack merge <pr> --yes` merges that PR and every unmerged one below it. GitHub rebases the layers above, and their plugins bring their checkouts to origin.

CI may run only on PRs based on the trunk (check the workflow's `pull_request.branches`): until a layer's base becomes the trunk, its checks are its worker's local verification.
