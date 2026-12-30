# Muzo Guard Action

GitHub Action for submitting pull request metadata to Muzo Guard for quality analysis.

## Usage

Add this workflow to your repository as `.github/workflows/muzo-guard.yml`:

```yaml
name: Muzo Guard

on:
  pull_request:
    types: [opened, synchronize, reopened, closed, labeled, unlabeled]

permissions:
  pull-requests: write
  contents: read

jobs:
  muzo-guard:
    runs-on: ubuntu-latest
    steps:
      - name: Muzo Guard
        uses: muzo-digital/guard-action@v1
        with:
          token: ${{ secrets.QG_INGEST_TOKEN }}
```

The token comes from the setup link Muzo sends you. Store it as the repository secret `QG_INGEST_TOKEN`.

## Inputs

| Input | Description | Required | Default |
|-------|-------------|----------|---------|
| `token` | The repository's Muzo Guard ingest token (from the setup link Muzo sends) | Yes | |
| `ingest-url` | Muzo Guard base URL | No | `https://portal.muzo.digital` |
| `poll-analysis` | Wait for the security analysis and update the PR comment (`true`/`false`) | No | `true` |

## Dependency list on merge

When a pull request is merged into the default branch, the action reads `package-lock.json` (v2/v3) and `pnpm-lock.yaml` at the merge commit (root plus up to 5 nested ones) and sends a `stack` field: the lockfile paths and, per direct dependency, its name, installed version and workspace (up to 500). The `stack` field holds no lockfile contents and no transitive packages. A repository without any JavaScript project gets an empty list. If the list could be incomplete, `stack` only says `scanned: false` with a reason: a lockfile cannot be read, the project has only a `package.json` or a lockfile of another package manager (yarn, bun, `npm-shrinkwrap.json`), or there are more than 5 nested lockfiles or more than 500 packages.

## Pending sweep

From 1.6.0 every run also asks the portal which pull requests of this repository are still waiting for their merge event, checks their state on GitHub and reports closed or merged ones back, so a missed event is repaired on the next run. It uses the same ingest token and the `pull-requests` read access the workflow above already grants; no extra secret or permission is needed. The sweep is best effort: a failure there is a warning and never fails the job.

## Versioning

- Use `@v1` to track the latest v1 release (recommended for most users)
- Pin to a specific commit if you prefer explicit control:

  ```yaml
  uses: muzo-digital/guard-action@<sha> # v1.0.0
  ```

  The trailing version comment lets Dependabot update the pin.

Dependabot can automatically update your action version with the `github-actions` package ecosystem.

## Troubleshooting

- Does your organization restrict which Actions may run (Settings → Actions → General → "Allow select actions")? Add `muzo-digital/guard-action@*` to the allowlist, otherwise the workflow cannot start.

- Temporary Muzo Guard outages (network errors, timeouts, HTTP 5xx or 429) are retried automatically: 4 attempts with backoff (~2s, ~5s, ~12s, honouring `Retry-After` up to 30s). If every attempt fails, the job fails; re-run it to send the PR event again. Other 4xx responses (invalid token, unknown repo) are not retried.

## License

See [LICENSE](LICENSE) for details. This source is published so customers can audit the code running in their repositories.
