---
name: signaldeck-release-deploy
description: Release, package and deploy SignalDeck. Use only for explicitly authorized SignalDeck release or deployment work; use signaldeck-ops-inspect for diagnosis-only requests.
metadata:
  short-description: Release and deploy SignalDeck with staged gates
---

# SignalDeck Release Deploy

Plugin upgrades and backup pruning are separately authorized operations.

From the repository root, prefix script names with `python3 .agents/skills/signaldeck-release-deploy/scripts/`. Only the repository root's `artifacts/` is ignored by Git.

## Authorization

- `plan` does not publish or deploy. Release planning still checks remote tags; verify credential authorization before running it.
- Release execution requires current release/tag/push authorization plus `--confirm-release vX.Y.Z`.
- Rollout requires current deployment authorization plus `--confirm-rollout <tag>@<release-sha-prefix>`. Pruning additionally requires `--confirm-prune <project>:keep-3`.
- Confirmation flags record authorization but never create it. Past tasks are evidence, not authorization.

## Preparation

1. Read `docs/operations.md`, `CONTRIBUTING.md` and the affected guides. Merge, commit and push only within the current authorization, and reach a clean `main` identical to `origin/main`.
2. Confirm the latest `main` CI is green before releasing: the tag's image workflow refuses to publish when the release commit's CI is not green.
3. For a rollout, run `$signaldeck-ops-inspect` with the verified `--host` and `--project` for preflight: current image and version, health, pins, databases, counts, backup capacity and drift.

## Release stage

1. Run `signaldeck_release.py plan --spec <patch|minor|major|X.Y.Z> --host <inspection-host>`.
2. Read [references/release-manifest.md](references/release-manifest.md).
3. Run `signaldeck_release.py execute --spec <spec> --confirm-release <tag> --host <inspection-host>` once.
4. If the tag and images were published but writing the manifest failed, use `recover --spec X.Y.Z --confirm-release vX.Y.Z --host <inspection-host>`.

## Rollout stage

1. Run `signaldeck_rollout.py plan --manifest <published.json> --host <host> --project <project>`.
2. Read [references/rollout-gates.md](references/rollout-gates.md). The rollout requires a verified target using the deployment-repository layout. Check the external deployment repository and its `deploy.sh` contract first; this checkout cannot verify them.
3. Run `execute` with the printed token and the same `--host` and `--project`. The rollout replaces only the application image; when the plugin comparison reports a changed plugin, follow [references/plugin-upgrade.md](references/plugin-upgrade.md) as a separate, explicitly authorized step.
4. On failure, report the failed stage and the recorded rollback command ([failure behavior](references/rollout-gates.md#failure-behavior)). Do not roll back or restore without an explicit decision.

## Completion

- Never create a GitHub Release, rerun failed workflows, force-push, deploy `latest`, run `deploy.sh restart` or `deploy.sh force` or `docker compose down -v`, or upgrade plugins inside an application rollout.
- When the deployment repository documents the running release, update that document within its own repository rules. Gate results and backup IDs stay in the rollout evidence.
- Lead the handoff with tag and release SHA, CI and image evidence, the immutable image, backup identity, gate results, plugin comparison, stopped or unverified states and required operator actions.
