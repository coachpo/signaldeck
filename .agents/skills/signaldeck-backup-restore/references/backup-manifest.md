# Backup manifest

A managed backup lives in `<deploy root>/backups/<project>/<UTC stamp>-managed/`. The directory is mode `0700` and every file `0600`. It stays unusable while `.incomplete` exists, and `manifest.json` is written atomically last.

## Scope

- Every non-template PostgreSQL database except `postgres`: custom dumps with a `pg_restore --list` check. The dumps carry no ownership or privileges (`--no-owner --no-acl`); the manifest records each database's owner role.
- Every project volume as `volume-<name>.tar.gz`, except the PostgreSQL data volume (covered by the dumps) and the uv cache (re-downloadable). Archives are listed back and their entry count recorded.
- `config-backend.env`, `config-compose.yml` and `config-plugin-defaults.json`: exact copies of the private runtime configuration and the files that change per deployment. `backend.env` carries the database passwords and the resource encryption key; without the same key, stored credentials cannot be decrypted.

## Consistency

A quiesced backup stops `app`, `dispatcher`, `worker` and `temporal` with a graceful timeout, keeps PostgreSQL healthy, and only then captures evidence and dumps; its evidence is `quiesced_exact`. Online evidence is `online_advisory`.

Before anything is stopped, free capacity must exceed twice the database size (eight times at compression level 0) plus the volume size plus 5 GiB.
