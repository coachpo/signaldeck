import type { ResultAttachment } from "@/lib/types/result";
import type { Json, PresentationSection, RunDetail } from "@/lib/types/workflow-platform";
import { findArtifacts } from "./artifact-references";
import { runWorkflow } from "./result-context";
import { fenced } from "./result-text";

type SelectedSection = { kind: Exclude<PresentationSection["kind"], "link">; label: string; path: string[] };
export type ArtifactPresentation = { sections: SelectedSection[]; unavailable?: boolean; unverified?: boolean };

// A newer result can include a confirmed attachment before the cached execution
// record reflects it. Rechecking that record cannot change a frozen declaration.
const undeclared: ArtifactPresentation = { sections: [], unavailable: true };
const unverified: ArtifactPresentation = { sections: [], unavailable: true, unverified: true };

export function readableArtifact(run: RunDetail, attachment: ResultAttachment) {
  return findArtifacts(attachment.reference).some(({ ref }) =>
    (ref.mediaType.startsWith("text/") || ref.mediaType.includes("json")) &&
    !artifactPresentation(run, attachment, ref.digest)?.unavailable,
  );
}

/** Resolve only selectors owned by this artifact's frozen workflow or node output. */
export function artifactPresentation(run: RunDetail | undefined, attachment: ResultAttachment, digest: string): ArtifactPresentation | undefined {
  if (!run) return attachment.evidenceId ? unverified : undefined;
  const workflow = runWorkflow(run);
  const item = attachment.evidenceId ? run.evidence.find((evidence) => evidence.id === attachment.evidenceId) : undefined;
  // Tool outputs may differ from their node's mapped output. A node selector is
  // not evidence that its tool envelope has the same shape or business meaning.
  if (item?.kind === "tool") {
    if (!workflow || workflow.presentation) return undeclared;
    const confirmed = item.status === "succeeded" &&
      findArtifacts(item.output).some(({ ref }) => ref.digest === digest);
    return confirmed ? undefined : unverified;
  }
  if (item && item.kind !== "node") return undeclared;
  const prefix = attachment.evidenceId ? `nodes.${item?.nodeId ?? attachment.nodeId}.output` : "workflow.output";
  const declarations = (workflow?.presentation?.sections ?? [])
    .filter((section) => section.kind !== "link")
    .filter((section) => section.ref === prefix || section.ref.startsWith(`${prefix}.`));
  if (workflow?.presentation && !declarations.length) return undeclared;
  if (attachment.evidenceId && !item) return unverified;
  if (!workflow?.presentation) return undefined;
  const source = item ? item.output : run.output;
  const location = findArtifacts(source).find(({ ref }) => ref.digest === digest);
  if (!location) return unverified;
  const storedPath = location.path.split(".").slice(1);
  if (storedPath.at(-1) === "$artifact") storedPath.pop();
  const sections = declarations.flatMap((declaration): SelectedSection[] => {
    const selectedPath = declaration.ref.slice(prefix.length).split(".").filter(Boolean);
    const common = Math.min(storedPath.length, selectedPath.length);
    if (!storedPath.slice(0, common).every((part, index) => part === selectedPath[index])) return [];
    return [{ kind: declaration.kind, label: declaration.label, path: selectedPath.slice(storedPath.length) }];
  });
  return { sections, unavailable: !sections.length };
}

export function projectedArtifactValues(text: string, mediaType: string, presentation: ArtifactPresentation) {
  if (presentation.unavailable) return [];
  let root: Json = text;
  if (mediaType.includes("json")) {
    try { root = JSON.parse(text) as Json; } catch { return []; }
  }
  return presentation.sections.flatMap((section) => {
    let value: Json | undefined = root;
    for (const part of section.path) {
      if (!value || typeof value !== "object") { value = undefined; break; }
      if (Array.isArray(value)) value = value[Number(part)];
      else value = Object.hasOwn(value, part) ? value[part] : undefined;
    }
    return value === undefined ? [] : [{ kind: section.kind, label: section.label, value }];
  });
}

export function projectedArtifactText(text: string, mediaType: string, presentation?: ArtifactPresentation) {
  if (!presentation) return text;
  const values = projectedArtifactValues(text, mediaType, presentation);
  if (!values.length) throw new Error("附件正文暂时无法展开。可从结果页下载原始附件核对。");
  if (values.length < presentation.sections.length) throw new Error("附件中部分内容尚未展开。请在结果页核对后再导出。");
  return values.map((section) => {
    const title = section.label.replace(/[\r\n]/g, " ");
    const body = section.kind === "receipt" ? "此项保存已确认。" : section.kind === "markdown" && typeof section.value === "string" ? section.value : fenced(JSON.stringify(section.value, null, 2), "json");
    return `## ${title}\n\n${body}`;
  }).join("\n\n");
}
