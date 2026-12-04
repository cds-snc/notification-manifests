# Manifest automation and the `main` ruleset

The release and image-update workflows create signed commits directly on `main`
using the Notify PR Bot GitHub App. They must not disable or rewrite branch
protection. GitHub ruleset bypass is scoped to an App identity, not to an
individual workflow.

## Current configuration

Classic branch protection on `main` has been removed. Effective rules on `main`
are all repository-level (checked with
`gh api repos/cds-snc/notification-manifests/rules/branches/main`) and are
split across three active rulesets:

| Ruleset | Rules | Bypass |
| --- | --- | --- |
| `main` | deletion, non-fast-forward, linear history | none |
| `main - notify-pr-bot direct push` | `helmfile-diff` required status check (strict), one required approval | `notify-pr-bot` (App ID 123022), `Always allow` |
| `commit signing` (all branches) | required signatures | none |

This matches what the workflows previously did by clearing protection: the App
can push to `main` without review or status checks. It cannot delete `main` or
force-push, and its commits must still be signed (the `commit-verified` action
uses GitHub's API, which signs them). The `dev` ruleset covers the `dev` branch
only. Ordinary writers remain subject to every rule.

Residual power of the App: pushing unreviewed, unchecked signed commits to
`main`. Bypass belongs to the App identity, not to a workflow, so any workflow
that can mint its token inherits it.

## Rollout notes

1. The same `PR_BOT_GITHUB_TOKEN` secret is used by `refresh_release_pr.yaml`.
   Inventory every workflow and installation that can mint the token before
   reducing App permissions.
2. Do not reintroduce the protection-toggle pattern. If the bypass must be
   disabled, remove the App from the bypass ruleset and use the normal
   reviewed path.
3. Rulesets aggregate with classic branch protection, and a ruleset bypass does
   not override classic rules. The classic `main` rule has been removed.
4. The development and staging workflows consume `repository_dispatch` payloads;
   command injection there is tracked in
   [cds-snc/notification-planning-core#997](https://github.com/cds-snc/notification-planning-core/issues/997)
   and is not fixed by this change. Until it is, a payload-driven exploit can
   use the App's bypass.
5. After verifying all uses, reduce the App's permissions to the minimum needed
   for its remaining workflows; remove `administration:write` if no other
   authorized use requires it.
6. Confirm the production ruleset and App permissions after rollout. Record
   configuration, test results, and audit evidence with
   [NOT-028](https://github.com/cds-snc/vuln-triage-nov-2026/issues/219).
