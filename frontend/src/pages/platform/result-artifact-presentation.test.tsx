import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { runFixture } from "./fixtures";
import { artifactPresentation, projectedArtifactText } from "./result-artifact-presentation";
import { ResultAttachmentView } from "./result-content";
import { ResultExport } from "./result-export";
import { confirmedContents, readableContent } from "./result-delivery";
import type { ResultAttachment, RunResult } from "@/lib/types/result";
const ref = { digest: `sha256:${"a".repeat(64)}`, sizeBytes: 100000, mediaType: "application/json" };
const stored = JSON.stringify({ renamedBody: "# 原文\n\nUser code: schema.operationId = 42;", operationId: "internal-operation", storedPath: "/private/runtime/data" });
const artifactQuery = vi.hoisted(() => vi.fn());
const download = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const read = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/use-workflow-platform", () => ({ useArtifact: artifactQuery }));
vi.mock("@/lib/api/workflow-platform", () => ({ workflowPlatformApi: { downloadArtifact: download, artifact: read } }));
const attachment: ResultAttachment = { kind: "artifact", label: "正文附件", evidenceId: "node-1", nodeId: "answer", reference: { $artifact: ref } };
function fixture() {
  const run = structuredClone(runFixture);
  run.spec.definition.workflows.main.presentation = { version: "signaldeck.presentation/1", sections: [
    { kind: "markdown", label: "正文", ref: "nodes.answer.output.renamedBody" },
    { kind: "receipt", label: "保存确认", ref: "nodes.answer.output" },
  ] };
  run.evidence[0].output = { $artifact: ref };
  run.evidence[0].status = "succeeded";
  return run;
}
const result: RunResult = { runId: "run-1", title: "正文", status: "succeeded", contentStatus: "available", body: null, receipt: null, dataTime: null, createdAt: "2026-09-12T00:00:00Z", finishedAt: null, cancelRequestedAt: null, origin: { kind: "manual" }, sources: [], missing: [], attachments: [attachment], unknownEvidenceIds: [], freshness: [], errorCode: null };
afterEach(() => { vi.clearAllMocks(); });
it("reads a large response through the frozen declared selector without exposing its envelope", async () => {
  const presentation = artifactPresentation(fixture(), attachment, ref.digest);
  artifactQuery.mockReturnValue({ data: stored });
  render(<ResultAttachmentView attachment={attachment} presentation={presentation} />);
  fireEvent.click(screen.getByRole("button", { name: "阅读附件正文" }));
  expect(screen.getByRole("heading", { name: "原文" })).toBeVisible();
  expect(screen.getByText("User code: schema.operationId = 42;")).toBeVisible();
  expect(screen.getByText("此项保存已确认。")).toBeVisible();
  expect(screen.queryByText(/internal-operation|private\/runtime/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "下载原始附件" }));
  expect(download).toHaveBeenCalledWith(ref.digest, "正文附件");
});
it.each(["constructor", "toString", "__proto__"])("requires an actual output field for a receipt named %s", (key) => {
  const run = fixture();
  const schema = { type: "object", properties: { [key]: { type: "string" }, text: { type: "string" } } };
  run.spec.definition.agents.assistant.outputSchema = schema;
  run.spec.definition.workflows.main.outputSchema = schema;
  run.spec.definition.workflows.main.presentation!.sections = [
    { kind: "receipt", label: "保存确认", ref: `nodes.answer.output.${key}` },
  ];
  const presentation = artifactPresentation(run, attachment, ref.digest);
  const missing = JSON.stringify({ text: "资料" });
  artifactQuery.mockImplementation((digest) => ({ data: digest ? missing : undefined }));
  render(<ResultAttachmentView attachment={attachment} presentation={presentation} />);
  fireEvent.click(screen.getByRole("button", { name: "阅读附件正文" }));
  expect(screen.queryByText("此项保存已确认。")).not.toBeInTheDocument();
  expect(screen.getByText(/所选正文尚未展开/)).toBeVisible();
  expect(() => projectedArtifactText(missing, ref.mediaType, presentation)).toThrow(/暂时无法展开/);
  const present = JSON.stringify({ [key]: "确认" });
  expect(projectedArtifactText(present, ref.mediaType, presentation)).toContain("此项保存已确认。");
});
it("exports only declared large content and preserves the user's original code", async () => {
  read.mockResolvedValue(stored);
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ResultExport result={result} run={fixture()} /></QueryClientProvider>);
  fireEvent.click(screen.getByText(/选择复制与导出的内容/));
  fireEvent.click(screen.getByLabelText(/读取并选入附件：正文附件/));
  expect(read).toHaveBeenCalledWith(ref.digest);
  await waitFor(() => expect(screen.getByRole("button", { name: "复制所选正文" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "复制所选正文" }));
  await screen.findByText("所选确认内容已复制。");
  const text = writeText.mock.calls[0][0];
  expect(text).toContain("User code: schema.operationId = 42;");
  expect(text).not.toMatch(/internal-operation|private\/runtime|sha256:/);
});
it("keeps selections separate when two origins project different sections of the same stored bytes", async () => {
  const run = fixture();
  run.spec.definition.workflows.main.presentation!.sections!.push(
    { kind: "receipt", label: "任务确认", ref: "workflow.output" },
  );
  const final = { kind: "artifact" as const, label: "任务附件", reference: attachment.reference };
  const client = new QueryClient();
  read.mockResolvedValue(stored);
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const { rerender } = render(<QueryClientProvider client={client}><ResultExport result={{ ...result, status: "running" }} run={run} /></QueryClientProvider>);
  fireEvent.click(screen.getByText(/选择复制与导出的内容/));
  fireEvent.click(screen.getByLabelText(/读取并选入附件：正文附件/));
  const copy = screen.getByRole("button", { name: "复制所选正文" });
  await waitFor(() => expect(copy).toBeEnabled());
  rerender(<QueryClientProvider client={client}><ResultExport result={{ ...result, attachments: [final, attachment] }} run={{ ...run, output: final.reference }} /></QueryClientProvider>);
  expect(screen.getByLabelText(/读取并选入附件：任务附件/)).not.toBeChecked();
  expect(screen.getByLabelText(/读取并选入附件：正文附件/)).toBeChecked();
  fireEvent.click(screen.getByLabelText(/读取并选入附件：正文附件/));
  fireEvent.click(screen.getByLabelText(/读取并选入附件：任务附件/));
  await waitFor(() => expect(copy).toBeEnabled());
  fireEvent.click(copy);
  await screen.findByText("所选确认内容已复制。");
  const text = writeText.mock.calls[0][0];
  expect(text).toContain("## 任务确认");
  expect(text).not.toMatch(/User code:|internal-operation|private\/runtime|sha256:/);
  expect(read).toHaveBeenCalledOnce();
});
it("reads and copies only an explicitly selected generic tool output confirmed by its own evidence", async () => {
  const run = fixture();
  delete run.spec.definition.workflows.main.presentation;
  const tool = { ...attachment, evidenceId: "tool-1", label: "服务附件" };
  run.evidence[2].status = "succeeded";
  run.evidence[2].output = tool.reference;
  const bytes = '{ "message": "# literal user text", "amount": "99999999999999999.01" }';
  artifactQuery.mockImplementation((digest) => ({ data: digest ? bytes : undefined }));
  read.mockResolvedValue(bytes);
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  render(<QueryClientProvider client={new QueryClient()}>
    <ResultAttachmentView attachment={tool} presentation={artifactPresentation(run, tool, ref.digest)} />
    <ResultExport result={{ ...result, attachments: [tool] }} run={run} />
  </QueryClientProvider>);
  expect(artifactQuery).not.toHaveBeenCalledWith(ref.digest);
  expect(read).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "阅读附件正文" }));
  expect(screen.getByText("# literal user text")).toBeVisible();
  expect(screen.getByText("99999999999999999.01")).toBeVisible();
  const copy = screen.getByRole("button", { name: "复制所选正文" });
  expect(copy).toBeDisabled();
  fireEvent.click(screen.getByText(/选择复制与导出的内容/));
  fireEvent.click(screen.getByLabelText(/读取并选入附件：服务附件/));
  await waitFor(() => expect(copy).toBeEnabled());
  fireEvent.click(copy);
  await screen.findByText("所选确认内容已复制。");
  expect(read).toHaveBeenCalledWith(ref.digest);
  expect(writeText.mock.calls[0][0]).toContain("```json\n" + bytes + "\n```");
  expect(writeText.mock.calls[0][0]).not.toMatch(/sha256:|tool-1/);
});
it.each(["missing", "unknown", "failed", "different-digest", "model"] as const)("does not read a generic attachment from unrelated evidence (%s)", (reason) => {
  const run = fixture();
  delete run.spec.definition.workflows.main.presentation;
  const tool = { ...attachment, evidenceId: "tool-1" };
  const record = run.evidence[2];
  record.status = reason === "unknown" || reason === "failed" ? reason : "succeeded";
  record.output = reason === "different-digest" ? { $artifact: { ...ref, digest: `sha256:${"b".repeat(64)}` } } : tool.reference;
  if (reason === "missing") run.evidence.pop();
  if (reason === "model") record.kind = "model";
  render(<QueryClientProvider client={new QueryClient()}>
    <ResultAttachmentView attachment={tool} presentation={artifactPresentation(run, tool, ref.digest)} />
    <ResultExport result={{ ...result, attachments: [tool] }} run={run} />
  </QueryClientProvider>);
  expect(screen.queryByRole("button", { name: "阅读附件正文" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByText(/选择复制与导出的内容/));
  expect(screen.getByLabelText(/读取并选入附件/)).toBeDisabled();
  expect(screen.getByRole("button", { name: "导出 Markdown" })).toBeDisabled();
  expect(read).not.toHaveBeenCalled();
});
it.each(["unknown", "succeeded"] as const)("does not interpret a tool envelope with selectors belonging to a differently mapped node (%s)", (status) => {
  const run = fixture();
  const toolAttachment = { ...attachment, evidenceId: "tool-1" };
  run.evidence[2].status = status;
  run.evidence[2].output = { $artifact: ref };
  const presentation = artifactPresentation(run, toolAttachment, ref.digest);
  expect(presentation?.unavailable).toBe(true);
  render(<ResultAttachmentView attachment={toolAttachment} presentation={presentation} />);
  expect(screen.getByText(/附件正文暂时无法展开/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "阅读附件正文" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "下载原始附件" })).toBeVisible();
  const content = confirmedContents({ ...result, attachments: [toolAttachment] }, run)[0];
  expect(readableContent(content)).toBe(false);
  expect(() => projectedArtifactText(stored, ref.mediaType, content.presentation)).toThrow(/暂时无法展开/);
});
it("keeps the result usable when a selected attachment cannot satisfy the frozen sections", async () => {
  read.mockResolvedValue('{"other":"private attachment data"}');
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const inline = { ...result, body: "Available summary" };
  render(<QueryClientProvider client={new QueryClient()}><ResultExport result={inline} run={fixture()} /></QueryClientProvider>);
  fireEvent.click(screen.getByText(/选择复制与导出的内容/));
  const select = screen.getByLabelText(/读取并选入附件：正文附件/);
  fireEvent.click(select);
  await screen.findByRole("alert");
  expect(select).toBeChecked();
  const copy = screen.getByRole("button", { name: "复制所选正文" });
  expect(copy).toBeDisabled();
  expect(screen.getByRole("button", { name: "导出 Markdown" })).toBeDisabled();
  fireEvent.click(select);
  fireEvent.click(copy);
  await screen.findByText("所选确认内容已复制。");
  expect(writeText.mock.calls[0][0]).toContain("Available summary");
  expect(writeText.mock.calls[0][0]).not.toContain("private attachment data");
});
it("keeps unmatched selectors incomplete instead of exporting the raw response", () => {
  const presentation = artifactPresentation(fixture(), attachment, ref.digest);
  expect(() => projectedArtifactText('{"other": "not the declared field"}', ref.mediaType, presentation)).toThrow(/部分内容尚未展开/);
});
