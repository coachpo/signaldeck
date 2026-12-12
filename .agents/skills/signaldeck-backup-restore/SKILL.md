---
name: signaldeck-backup-restore
description: Create, validate, inventory, retain and restore-test SignalDeck backups for rollback or disaster recovery; execution always needs current explicit authorization.
metadata:
  short-description: Back up and restore-test SignalDeck with safe gates
---

# SignalDeck Backup Restore

The scripts support only the deployment-repository layout: one Compose file at `<deploy root>/<stack>/compose.yml` with `backend.env` and `plugin-defaults.json` beside it, and backups under `<deploy root>/backups/` unless `--backup-root` names another absolute path. A stack whose env file is `.env`, or a host run from `docker/compose.production.yml` with `production.env`, is outside this layout; a backup there would omit the env file and its encryption key.

From the repository root, prefix script names with `python3 .agents/skills/signaldeck-backup-restore/scripts/`. Pass the verified target explicitly, including `--host` for plans. Obtain authorization for each use of SSH credentials.

## Authorization

- Backup execution requires current authorization plus `--confirm-backup <project>`.
- The restore drill requires `--confirm-drill <manifest-sha-prefix>`.
- Pruning requires `--confirm-prune <project>:keep-3`. Switching a live instance to a backup is a separate destructive scope described in [references/restore.md](references/restore.md).
- Deployment or backup authorization does not authorize pruning or a live restore, and past authorization does not carry into a new task.

## Backup

1. With authorization for SSH and temporary Docker containers, run `signaldeck_backup.py plan --host <host> --project <project>`.
2. Prefer `quiesced` for upgrade and rollback points. `online` is allowed only when the caller accepts that writes after the dump are outside the restore point.
3. Read [references/backup-manifest.md](references/backup-manifest.md), then run `execute` with `--confirm-backup` and the same `--host` and `--project`. A quiesced backup leaves `app`, `dispatcher`, `worker` and `temporal` stopped for the caller's cutover unless `--restart-on-success` is given.
4. If backup or the restart fails, report both failures and the final observed service state.

## Restore drill

Run `signaldeck_restore_check.py plan --manifest <remote manifest.json> --host <host>`, then `execute` with the printed `--confirm-drill` token and the same `--host`.

## Retention

Use `signaldeck_prune_backups.py` with explicit `--host` and `--project`, following [references/retention.md](references/retention.md). Without explicit prune authorization, report retention as `not_requested`.

## Completion

- Report configuration and credential evidence only as the [secret rule](../signaldeck-ops-inspect/SKILL.md#autonomy) allows.
- Lead with the outcome, then manifest and backup identity, verification results, retained or deleted paths, the state of the stack, failures, limitations and the next required action.
