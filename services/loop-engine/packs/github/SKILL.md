# GitHub Pack (`github`)

Connect an existing GitHub account or organization in read-only mode.

## Quick Start (Connect Existing)

1. Provide a least-privilege token via environment variable (or authenticate locally with the `gh` CLI):
   - `GITHUB_TOKEN` (fine-grained token with read-only access to repositories, pull requests, and checks)
2. Verify connectivity with the read-only probe:
   - `GET https://api.github.com/rate_limit` -> HTTP `200`
3. Default actions are strictly read-only:
   - `list_repos`
   - `list_pull_requests`
   - `get_ci_status`

## Security Notes

- Never hardcode personal access tokens or GitHub App private keys in `pack.json`.
- Scope `GITHUB_TOKEN` strictly to the repositories needed for inspection.
