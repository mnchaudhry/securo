# Git rules

Branches, commits, pull requests, releases, and keeping the two repos in sync.

## Repositories

| Remote | Repo | Role |
| --- | --- | --- |
| `origin` | `git@mnc.github.com:mnchaudhry/securo.git` | **Primary.** PRs, reviews and releases happen here. Render deploys the backend + MCP server from its `main`. |
| `deploy` | `git@nch101.github.com:naumanchaudhry101/securo.git` | **Vercel mirror.** The Vercel project `securo` (team `nimun-thing`) builds the frontend from its `main`. |
| `upstream` | `https://github.com/securo-finance/securo.git` | The open-source project. Fetch-only, no tags, push disabled. |

The deploy target is a profile in `scripts/deploy-targets.mjs`. The active one is
`scripts/.active-deploy-profile` (or `SECURO_DEPLOY_PROFILE`). To fail over to a new
Vercel/GitHub account, add a profile there and run `npm run pipeline -- set-deploy <name>`.

### Vercel deploy rule

Vercel (Hobby) blocks a deployment when the commit author isn't the GitHub user
linked to the Vercel account. The pipeline therefore ends every release with an
empty `Release vX.Y.Z` commit authored as the active deploy profile
(`naumanchaudhry101`), which is what Vercel builds.

### GitHub CLI accounts

- Primary PRs and releases run as **`mnchaudhry`**.
- Deploy-mirror releases run as **`naumanchaudhry101`**.
- The pipeline switches `gh` before every call and switches back to `mnchaudhry` at the end.

## Pipeline

```bash
npm run pipeline:status                          # main/dev hashes: local vs origin vs deploy
npm run pipeline:sync                            # push all branches + tags to both repos
npm run pipeline -- merge-feature feat/some-thing  # PR into dev on primary, merge, mirror
npm run release:patch                            # dev -> main release, tag, mirror, GitHub releases
npm run release:minor
npm run pipeline -- hotfix hotfix/some-fix       # PR into main (Release vX.Y.Z) + dev (Hotfix …)
```

`release` does, in order: check the tree is clean → compute the next tag (first release
is `v1.0.0`) → open and merge `Release vX.Y.Z` (dev → main) on primary → add the
deploy-author commit on `main` → tag → push `main` + tag to both repos → publish
GitHub releases on both → merge `main` back into `dev` and push to both → print
the sync table.

## Pulling from upstream

```bash
git fetch upstream
git checkout -b feat/sync-upstream-YYYY-MM dev
git merge upstream/main
# resolve conflicts (render.yaml, frontend/vercel.json, scripts/ are ours), then:
npm run pipeline -- merge-feature feat/sync-upstream-YYYY-MM
```

## Branches

- **Never push directly to `dev` or `main`.** Branch and open a PR.
- Prefixes: `feat/`, `fix/`, `hotfix/` only, followed by 3–4 kebab-case words
  (`feat/receipt-upload-flow`, `fix/budget-rollover-math`, `hotfix/login-redirect-loop`).

## Commit messages and PR titles

A message completes the sentence "When this commit merges, it will …" (that phrase
is never written). Start with the verb:

```
Add receipt upload to transactions
Fix budget rollover on month boundary
Hotfix login redirect loop
```

| Branch | Title starts with |
| --- | --- |
| `feat/` | a verb: Add, Update, Remove … (no `feat:` prefix) |
| `fix/` | `Fix` |
| `hotfix/` | `Hotfix` |

Hotfix PRs: into `main` the title is `Release vX.Y.Z` (next patch); into `dev` it is
`Hotfix {what the hotfix is}`.
