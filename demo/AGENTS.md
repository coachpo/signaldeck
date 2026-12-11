# Demo Workflow Package Guide

- Keep YAML portable: no credentials, machine-local endpoints, database IDs or live Run IDs.
- Before changing a tool binding, verify tool identities, schemas and required grants against the plugin's release definition. Read a running `GET /release` descriptor only from an authorized target.
- Keep example-specific copy, defaults, input hints and result selectors in the package. Update the [example import and resource guide](../docs/workflow-examples.md) when prerequisites or visible outcomes change.
