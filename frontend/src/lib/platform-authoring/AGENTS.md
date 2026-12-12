# Platform Authoring Library Guide

- Keep transformations pure: no React, DOM, network, toast or query cache. Use the YAML document API to edit the same AST; never parse or mutate YAML with regex or splitting.
- Round trips preserve annotations and untouched fields, and distinguish omission, null, empty and newly defaulted values. Keep scalar, array, object and null roots unwrapped. Rebase array paths after edits, keep diagnostic tokens shared by codecs and forms, and report labels to users rather than raw paths.
- Keep schema titles and descriptions out of runtime fields. Treat [resource references](common/resource-ref.ts) as keys or pinned versions, not workflow wiring paths.
- Check [codec and generated-form round trips](../../../CONTRIBUTING.md#验证) against [Core authoring limits](../../../ARCHITECTURE.md).
