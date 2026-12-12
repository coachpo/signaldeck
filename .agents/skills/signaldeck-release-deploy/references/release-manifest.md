# Release manifest

## Release flow

[CONTRIBUTING.md](../../../../CONTRIBUTING.md#发布) · [docs/operations.md](../../../../docs/operations.md#发布与镜像版本). Do not push `main` while a release is in flight: the CI concurrency group cancels the release commit's CI, and the image workflow then refuses to publish.

## Acceptance and source identity

Record the accepted source SHA and its test evidence before releasing. The release commit must differ from it only in the six version surfaces; otherwise validate the extra changes before treating the earlier acceptance as release evidence.

## Published artifact

The image must be a single-platform manifest whose OCI revision is the release SHA, whose OCI version is the release version, and whose platform matches the deployment host. The script uses `GITHUB_TOKEN` only when already set and otherwise uses the public API. If `release.sh` leaves a partial state, stop and report it instead of reverting or tagging again.

`recover --spec X.Y.Z --confirm-release vX.Y.Z` rebuilds the same manifest from existing facts only: clean, current `main`, identical local and remote tags and the tag commit in `main` history. Apart from fetching `origin/main` and tags, it never changes Git or the registry, and it refuses to overwrite a manifest.
