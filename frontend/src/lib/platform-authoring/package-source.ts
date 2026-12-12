import { isMap, isScalar, isSeq, parseDocument, Scalar, stringify } from "yaml";
import type {
  JsonObject,
  PackageDefinition,
} from "@/lib/types/workflow-platform";
export function parseDefinition(source: string): PackageDefinition {
  const document = parseDocument(source, { uniqueKeys: true });
  if (document.errors.length) throw new Error(document.errors[0].message);
  const value: unknown = document.toJS({ maxAliasCount: 0 });
  if (
    !value ||
    typeof value !== "object" ||
    !("apiVersion" in value) ||
    value.apiVersion !== "signaldeck.workflowPackage/v2" ||
    !("metadata" in value) ||
    !("agents" in value) ||
    !("workflows" in value)
  )
    throw new Error(
      "A v2 Workflow Package requires metadata, agents and workflows.",
    );
  const object = value as Record<string, unknown>;
  for (const section of ["metadata", "agents", "workflows"])
    if (
      !object[section] ||
      typeof object[section] !== "object" ||
      Array.isArray(object[section])
    )
      throw new Error(`${section} must be an object.`);
  const metadata = object.metadata as Record<string, unknown>;
  if (typeof metadata.key !== "string" || typeof metadata.name !== "string")
    throw new Error("Package key and name must be strings.");
  return value as PackageDefinition;
}

/** Controls edit the source as parsed, not the server's aliases or coerced scalar types. */
export function preservesSourceShape(source: unknown, normalized: unknown): boolean {
  if (source === null || normalized === null) return source === normalized;
  if (typeof source !== "object") return typeof source === typeof normalized;
  if (Array.isArray(source)) {
    if (!Array.isArray(normalized)) return false;
    // The compiler sorts and deduplicates lists of dependency and grant names.
    if (source.length !== normalized.length) {
      const names = new Set(source);
      return source.every((item) => typeof item === "string") &&
        normalized.length === names.size && normalized.every((item) => names.has(item));
    }
    return source.every((item, index) => preservesSourceShape(item, normalized[index]));
  }
  if (!normalized || typeof normalized !== "object" || Array.isArray(normalized))
    return false;
  const fields = normalized as Record<string, unknown>;
  return Object.entries(source).every(([key, value]) =>
    Object.hasOwn(fields, key) && preservesSourceShape(value, fields[key]),
  );
}

// A control can replace an entire group, including untouched siblings it
// received as JS numbers. Keep the exact integer at its original YAML path.
function withOriginalIntegers(node: unknown, value: unknown): unknown {
  if (isScalar(node) && typeof node.value === "bigint" && Number(node.value) === value)
    return node.value;
  if (isSeq(node) && Array.isArray(value))
    return value.map((child, index) => withOriginalIntegers(node.items[index], child));
  if (isMap(node) && value && typeof value === "object" && !Array.isArray(value))
    return Object.fromEntries(Object.entries(value).map(([key, child]) =>
      [key, withOriginalIntegers(node.get(key, true), child)],
    ));
  return value;
}

export function updateSource(
  source: string,
  path: string[],
  value: unknown,
): string {
  parseDefinition(source);
  const document = parseDocument(source, { uniqueKeys: true, intAsBigInt: true });
  if (value === undefined) document.deleteIn(path);
  else {
    document.setIn(path, withOriginalIntegers(document.getIn(path, true), value));
    // Core resolves more plain strings as numbers or dates. setIn preserves
    // an existing scalar's style, while newly inserted fields use the default.
    const edited = document.getIn(path, true);
    if (isScalar(edited) && typeof edited.value === "string")
      edited.type = Scalar.QUOTE_DOUBLE;
  }
  return document.toString({ defaultStringType: Scalar.QUOTE_DOUBLE });
}
export function parseObject(value: string): JsonObject {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("Enter a valid JSON object.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error("Enter a JSON object.");
  return parsed as JsonObject;
}
export const initialPackageSource = stringify({
  apiVersion: "signaldeck.workflowPackage/v2",
  metadata: { key: "new-workflow", name: "New workflow", description: "" },
  agents: {
    assistant: {
      name: "Assistant",
      inputSchema: { type: "object", properties: {} },
      outputSchema: { type: "string" },
      strategy: {
        kind: "model",
        modelRef: "default-model",
        prompt: "Respond to the supplied input.",
      },
      tools: [],
      resources: [],
    },
  },
  workflows: {
    main: {
      name: "Main",
      inputSchema: { type: "object", properties: {} },
      outputSchema: { type: "string" },
      nodes: {
        answer: { uses: "assistant", inputMapping: { ref: "workflow.input" } },
      },
      outputMapping: { ref: "nodes.answer.output" },
    },
  },
});
