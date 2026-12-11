# Platform Authoring Library Guide

- Keep transformations pure: no React, DOM, network, toast or query cache. Use the YAML document API to edit the same AST; never parse or mutate YAML with regex or splitting.
- Round trips preserve annotations and untouched fields, and distinguish omission, null, empty and newly defaulted values. Keep scalar, array, object and null roots unwrapped. Rebase array paths after edits, keep diagnostic tokens shared by codecs and forms, and report labels to users rather than raw paths.
- Schema titles and descriptions are display metadata, not runtime fields. Resource references identify a key or pinned version, not a workflow wiring path. Preserve the format without inserting absent annotations into existing source.
- Run the colocated codec tests and generated-form regression when changing schema or value round trips. Core validation remains authoritative; see the [known authoring limits](../../../ARCHITECTURE.md).
