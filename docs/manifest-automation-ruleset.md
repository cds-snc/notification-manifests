# Manifest automation and the `main` ruleset

The release and image-update workflows create signed commits directly on `main`
using the Notify PR Bot GitHub App. They must not disable or rewrite branch
protection. GitHub ruleset bypass is scoped to an App identity, not to an
individual workflow. An App with `Always allow` can bypass every rule in the
ruleset and push directly to the targeted branch.

## Current configuration observed

At the last repository API check, classic branch protection was absent and an
active repository ruleset named `main` targeted `refs/heads/main`. It requires:

- Required status check `helmfile-diff` (strict).
- One required pull-request approval.
- Required linear history.
- No branch deletion or non-fast-forward updates.

That `main` ruleset currently has **no bypass actors**, so direct commits from
the automation App are not allowed. The repository also has an active `dev`
ruleset with the same protections, an active commit-signing ruleset targeting
all branches with no bypass actors, and a Copilot review ruleset in evaluate
mode for the default branch. Organization-level rulesets, the installed PR Bot
App identity, its permissions, and its other installations still need
verification by an organization administrator.

## Required settings rollout

Do not enable the App bypass until the effective repository and organization
rules have been reviewed and the payload security gate below is resolved.

1. Verify the App ID and installation identity behind `PR_BOT_GITHUB_TOKEN`.
   Inventory every workflow and installation that can mint its token. The same
   secret is also used by `refresh_release_pr.yaml`; review that workflow and
   all external App installations before reducing App permissions.
2. In a controlled test repository, verify an active `main` ruleset preserves
   the current required review, `helmfile-diff` status check, and
   linear-history controls. Add only the verified PR Bot App as a bypass actor.
   Direct-push workflows require `Always allow`; pull-request-only bypass does
   not permit these workflows to push directly.
3. Keep rules the App must not bypass in separate rulesets without that App as a
   bypass actor. In particular, retain the active commit-signing ruleset and
   verify that commits created by `commit-verified` satisfy it.
4. Verify the complete effective configuration, including organization rules.
   Rulesets aggregate with each other and with classic branch-protection rules;
   a ruleset bypass does not override classic branch protection. The classic
   `main` rule has already been removed; do not reintroduce the protection-toggle
   pattern.
5. After verifying all uses, reduce the App's permissions to the minimum needed
   for its remaining workflows; remove `administration:write` if no other
   authorized use requires it.
6. Confirm the production ruleset and App permissions after rollout. Record
   configuration, test results, and audit evidence with
   [NOT-028](https://github.com/cds-snc/vuln-triage-nov-2026/issues/219).

## Security gate and rollback

The development and staging image-update workflows consume `repository_dispatch`
payloads, and command injection in that input handling is tracked separately in
[cds-snc/notification-planning-core#997](https://github.com/cds-snc/notification-planning-core/issues/997).
Ruleset bypass does not fix that issue. Because bypass is granted to the App
identity, do not grant that identity direct-push bypass while an exploitable
payload path can access it; resolve #997 or isolate the bypass-capable identity
from those untrusted workflow contexts first.

Test in an equivalent controlled repository that the intended App can update
the target branch, ordinary writers cannot push directly, and unrelated rules
remain enforced. On failure, disable the App's bypass and use the normal
reviewed update path while investigating. Do not restore the old protection
toggle pattern.
