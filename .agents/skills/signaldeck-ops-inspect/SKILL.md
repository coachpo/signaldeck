---
name: signaldeck-ops-inspect
description: Inspect the SignalDeck repository and self-hosted Compose deployment. Use for SignalDeck operations reconnaissance, rollout preflight, audits or status reports; do not deploy, back up, restore or prune.
metadata:
  short-description: Inspect SignalDeck operational state safely
---

# SignalDeck Ops Inspect

## Inspect

1. Resolve the repository root and read the root `AGENTS.md`, `release.sh` and `docs/operations.md`.
2. Read [references/evidence-contract.md](references/evidence-contract.md) and verify the host and Compose project named for this task.
3. Only with authorization for SSH, any configured `GITHUB_TOKEN` and temporary Docker containers on the host, run from the repository root: `python3 .agents/skills/signaldeck-ops-inspect/scripts/signaldeck_ops_snapshot.py --check --host <host> --project <project>`. Use stdout by default; use `--output` only when retained evidence was requested, under ignored `artifacts/evidence/signaldeck-ops/`.
4. Treat discovered Compose labels, mounts, image identity, health, databases and counts as observation-time truth.

## Autonomy

- Do not release, deploy, pull, back up, restore, prune, restart or edit deployment files. Route authorized changes to `$signaldeck-release-deploy` or `$signaldeck-backup-restore`.
- Secret rule for every SignalDeck operator skill: report configuration, credentials and backup artifacts only as presence, path, mode, size, timestamp or hash. Never expose container environment values, `backend.env` lines other than the version, profile and plugin selections, database URLs, keys, credentials or provider payloads, and select named fields instead of dumping `docker inspect` or `docker compose config` output.

## Completion

- If `--check` fails or sources conflict, stop at diagnosis and name the exact drift and the smallest missing evidence.
