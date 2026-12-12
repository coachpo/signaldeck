import { isMap, parseDocument } from "yaml";
import {
  requestPlatform,
  requestPlatformText,
  downloadPlatformFile,
  toPathSegment as segment,
} from "@/lib/api-client";
import type {
  ExecutionOptions,
  Json,
  Plugin,
  PluginRelease,
  Resource,
  ResourceWrite,
  RunDetail,
  RunSummary,
  Schedule,
  ScheduleConfig,
  ScheduleFire,
  ValidationResult,
  WorkflowPackage,
} from "@/lib/types/workflow-platform";

/** The preview and submission always refer to the same validated JSON object. */
export class PluginInstallation {
  readonly release: PluginRelease;
  readonly #releaseJson: string;

  constructor(text: string) {
    // JSON.parse enforces JSON syntax. Use the document tree only for unique
    // keys and source offsets, never to reinterpret numbers in the contract.
    const parsed = JSON.parse(text);
    // A bare CR is legal JSON whitespace. Normalize it only for the parser,
    // keeping offsets identical to the validated source used for submission.
    const document = parseDocument(text.replaceAll("\r", " "), { schema: "json", uniqueKeys: true });
    if (document.errors.length || !isMap(document.contents)) throw new Error();
    const node = Object.hasOwn(parsed, "release")
      ? document.get("release", true)
      : document.contents;
    if (!isMap(node) || !node.range) throw new Error();
    this.#releaseJson = text.slice(node.range[0], node.range[1]);
    const value = JSON.parse(this.#releaseJson);
    if (
      !Array.isArray(value.tools) ||
      !value.tools.every((tool: unknown) => tool && typeof tool === "object" && !Array.isArray(tool)) ||
      !value.configSchema || typeof value.configSchema !== "object" || Array.isArray(value.configSchema) ||
      !["pluginId", "releaseId", "endpoint", "artifactDigest", "contractDigest", "protocolVersion"]
        .every((key) => typeof value[key] === "string" && value[key])
    ) throw new Error();
    const endpoint = new URL(value.endpoint);
    if (!["http:", "https:"].includes(endpoint.protocol) || endpoint.username ||
      endpoint.password || endpoint.search || endpoint.hash) throw new Error();
    this.release = value;
  }

  registrationBody() {
    // Only the release object crosses the boundary. An installation file
    // cannot opt into activation or supply other request fields.
    return new Blob(['{"release":', this.#releaseJson, ',"enabled":false}'], {
      type: "application/json",
    });
  }
}

export const workflowPlatformApi = {
  packages: () =>
    requestPlatform<{ items: WorkflowPackage[] }>("/workflow-packages"),
  package: (key: string) =>
    requestPlatform<WorkflowPackage>(`/workflow-packages/${segment(key)}`),
  savePackage: (source: string, key?: string) =>
    requestPlatform<WorkflowPackage>(
      key ? `/workflow-packages/${segment(key)}` : "/workflow-packages",
      { method: key ? "PATCH" : "POST", body: { manifestSource: source } },
    ),
  validate: (source: string) =>
    requestPlatform<ValidationResult>("/workflow-packages/validate-manifest", {
      method: "POST",
      body: { manifestSource: source },
    }),
  launch: (
    key: string,
    workflowKey: string,
    parameters: Json,
    launchId: string,
    executionOptions?: ExecutionOptions,
  ) =>
    requestPlatform<RunSummary>(`/workflow-packages/${segment(key)}/launches`, {
      method: "POST",
      body: { workflowKey, parameters, launchId, executionOptions },
    }),
  runs: () => requestPlatform<{ items: RunSummary[] }>("/runs"),
  run: (id: string) => requestPlatform<RunDetail>(`/runs/${segment(id)}`),
  cancel: (id: string) =>
    requestPlatform<RunSummary>(`/runs/${segment(id)}/cancel`, {
      method: "POST",
    }),
  rerun: (id: string, launchId: string) =>
    requestPlatform<RunSummary>(`/runs/${segment(id)}/rerun`, {
      method: "POST",
      body: { launchId },
    }),
  resources: () => requestPlatform<{ items: Resource[] }>("/resources"),
  saveResource: (body: ResourceWrite) =>
    requestPlatform<Resource>("/resources", {
      method: "POST",
      body: {
        resourceId: body.resourceId,
        kind: body.kind,
        config: body.config,
        ...(body.credentials !== undefined
          ? { credentials: body.credentials }
          : {}),
      },
    }),
  plugins: () => requestPlatform<{ items: Plugin[] }>("/plugins"),
  savePlugin: (installation: PluginInstallation) =>
    requestPlatform<Plugin>("/plugins", {
      method: "POST",
      body: installation.registrationBody(),
    }),
  enablePlugin: (id: string, enabled: boolean) =>
    requestPlatform<Plugin>(
      `/plugins/${id.split("/").map(segment).join("/")}`,
      { method: "PATCH", body: { enabled } },
    ),
  schedules: () => requestPlatform<{ items: Schedule[] }>("/schedules"),
  schedule: (id: string) =>
    requestPlatform<Schedule>(`/schedules/${segment(id)}`),
  scheduleFires: (id: string) =>
    requestPlatform<{ items: ScheduleFire[] }>(
      `/schedules/${segment(id)}/fires`,
    ),
  saveSchedule: (body: ScheduleConfig) =>
    requestPlatform<Schedule>(
      body.id ? `/schedules/${segment(body.id)}` : "/schedules",
      {
        method: body.id ? "PATCH" : "POST",
        body: {
          ...(!body.id && body.creationId
            ? { requestId: body.creationId }
            : {}),
          name: body.name,
          packageKey: body.packageKey,
          workflowKey: body.workflowKey,
          parameters: body.parameters,
          executionOptions: body.executionOptions,
          cron: body.cron,
          timeZone: body.timeZone,
          overlapPolicy: body.overlapPolicy,
          catchupWindowSeconds: body.catchupWindowSeconds,
          paused: body.paused,
        },
      },
    ),
  deleteSchedule: (id: string) =>
    requestPlatform<void>(`/schedules/${segment(id)}`, { method: "DELETE" }),
  triggerSchedule: (id: string, triggerId: string) =>
    requestPlatform<{ triggerId: string; status: "accepted" }>(
      `/schedules/${segment(id)}/trigger`,
      { method: "POST", body: { triggerId } },
    ),
  artifact: (digest: string) =>
    requestPlatformText(`/artifacts/${segment(digest)}`),
  downloadArtifact: (digest: string, filename = "任务附件") =>
    downloadPlatformFile(`/artifacts/${segment(digest)}`, { filename }),
};
