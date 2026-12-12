import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { runFixture } from "./fixtures";
import { ResultComparePage } from "./result-compare";
import { queryKeys } from "@/lib/query-keys";
import type { RunResult } from "@/lib/types/result";
const base: RunResult = {
  runId: "left", title: "正文", status: "succeeded", contentStatus: "available", body: "same body", receipt: null,
  dataTime: null, createdAt: "2026-09-10T00:00:00Z", finishedAt: "2026-09-10T00:01:00Z", cancelRequestedAt: null, origin: { kind: "manual" }, sources: ["source"], missing: [], attachments: [], unknownEvidenceIds: [], freshness: [], errorCode: null,
};
function mount(overrides: Partial<RunResult> = {}, search = "left=left&right=right&leftSection=body&rightSection=body", read?: (url: string) => Promise<Response>, rightRun: typeof runFixture | Promise<typeof runFixture> = runFixture) {
  const fetch = vi.fn(async (url: string) => {
    if (url.includes("/runs?")) return new Response(JSON.stringify({ items: [{ id: "right", title: "最近结果", status: "succeeded", createdAt: base.createdAt }], total: 1, limit: 10, offset: 0, snapshotAt: base.createdAt }), { headers: { "content-type": "application/json" } });
    if (url.includes("/artifacts/")) return read ? read(url) : new Response("large artifact text");
    const id = url.includes("/left/") || url.endsWith("/left") ? "left" : "right";
    if (url.endsWith(`/runs/${id}`)) return new Response(JSON.stringify({ ...(id === "right" ? await rightRun : runFixture), id }), { headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify(url.endsWith("/reuse") ? { sourceRunId: id, packageKey: "p", workflowKey: "w", packageHash: `hash-${id}`, parameters: { arbitrary: id }, inputSchema: {} }
      : { ...base, runId: id, ...(id === "right" ? overrides : {}) }), { headers: { "content-type": "application/json" } });
  });
  vi.stubGlobal("fetch", fetch);
  const router = createMemoryRouter([{ path: "/runs/compare", element: <ResultComparePage /> }], { initialEntries: [`/runs/compare?${search}`] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { unmount } = render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  return { fetch, router, unmount, updateRight: (changes: Partial<RunResult>) => act(() => {
    client.setQueryData(queryKeys.platform.runs.result("right"), { ...base, runId: "right", ...overrides, ...changes });
  }) };
}
afterEach(() => vi.unstubAllGlobals());
it("retains original input and unknown status with identical text without exposing identifiers", async () => {
  const { router } = mount({ status: "cancelled", contentStatus: "unknown", cancelRequestedAt: "2026-09-10T00:00:30Z" });
  expect(await screen.findByText(/所选正文相同/)).toBeVisible();
  expect(screen.queryByText(/hash-left|hash-right/)).not.toBeInTheDocument();
  fireEvent.click(await within(screen.getByRole("region", { name: "右侧结果" })).findByText("完整输入"));
  expect(await within(screen.getByRole("region", { name: "右侧结果" })).findByText("right", { exact: true })).toBeVisible();
  expect(screen.getByText(/保存状态待核实；当前仅比较/)).toBeVisible();
  expect(screen.getByText(/已请求取消；已确认的外部操作仍会保留/)).toBeVisible();
  expect(router.state.location.search).toContain("left=left");
  expect(router.state.location.search).toContain("right=right");
});
it("keeps a write warning confined to the affected comparison side until its reads agree", async () => {
  const run = { ...runFixture, status: "cancelled" as const, hasUnknownEffects: true };
  const { fetch } = mount({ status: "cancelled", contentStatus: "partial" }, undefined, undefined, run);
  const right = within(await screen.findByRole("region", { name: "右侧结果" }));
  const left = within(screen.getByRole("region", { name: "左侧结果" }));
  expect(await right.findByText(/保存状态待核实；当前仅比较/)).toBeVisible();
  expect(left.queryByText(/保存状态待核实/)).toBeNull();
  run.hasUnknownEffects = false;
  fireEvent.click(right.getByRole("button", { name: "重新核对右侧保存状态" }));
  await waitFor(() => expect(right.queryByText(/保存状态待核实/)).toBeNull());
  expect(fetch.mock.calls.filter(([url]) => url.endsWith("/runs/right"))).toHaveLength(2);
  expect(fetch.mock.calls.filter(([url]) => url.endsWith("/right/result"))).toHaveLength(2);
  expect(fetch.mock.calls.filter(([url]) => url.endsWith("/left/result"))).toHaveLength(1);
  expect(fetch.mock.calls.some(([url]) => url.includes("/artifacts/"))).toBe(false);
});

it("requires explicit attachment reading even with a fixed selection URL", async () => {
  const { fetch } = mount({ body: null, attachments: [{ kind: "artifact", label: "大正文", reference: { digest: `sha256:${"a".repeat(64)}`, mediaType: "text/plain", sizeBytes: 100000 } }] }, "left=left&right=right&leftSection=body&rightSection=artifact:0:0");
  const read = await screen.findByRole("button", { name: "读取右侧所选附件" });
  expect(fetch.mock.calls.some(([url]) => url.includes("/artifacts/"))).toBe(false);
  fireEvent.click(read);
  await waitFor(() => expect(within(screen.getByRole("region", { name: "右侧结果" })).getByText("large artifact text")).toBeVisible());
  expect(screen.getByText("左侧删除")).toBeVisible();
  expect(screen.getByText("右侧新增")).toBeVisible();
});

it("does not report an empty comparison while the only attachment's source is loading", async () => {
  let resolveRun!: (run: typeof runFixture) => void;
  const details = new Promise<typeof runFixture>((resolve) => { resolveRun = resolve; });
  const reference = { $artifact: { digest: `sha256:${"e".repeat(64)}`, sizeBytes: 100000, mediaType: "text/plain" } };
  const run = structuredClone(runFixture);
  run.status = "failed";
  run.evidence[2].status = "unknown";
  const { fetch } = mount({
    status: run.status, contentStatus: "partial", body: null,
    attachments: [{ kind: "artifact", label: "服务附件", evidenceId: "tool-1", reference }],
  }, "left=left&right=right&leftSection=body&rightSection=artifact:0:0", undefined, details);
  const right = within(await screen.findByRole("region", { name: "右侧结果" }));
  expect(await right.findByText("正在准备附件内容…")).toBeVisible();
  expect(right.queryByText(/此运行没有可比较的确认正文/)).not.toBeInTheDocument();
  expect(right.queryByRole("button", { name: "读取右侧所选附件" })).not.toBeInTheDocument();
  resolveRun(run);
  const recheck = await right.findByRole("button", { name: "重新核对右侧附件来源" });
  expect(right.queryByText(/此运行没有可比较的确认正文/)).not.toBeInTheDocument();
  expect(right.queryByRole("button", { name: "读取右侧所选附件" })).not.toBeInTheDocument();
  run.evidence[2].status = "succeeded";
  run.evidence[2].output = reference;
  fireEvent.click(recheck);
  const read = await right.findByRole("button", { name: "读取右侧所选附件" });
  expect(fetch.mock.calls.filter(([url]) => url.endsWith("/runs/right"))).toHaveLength(2);
  expect(fetch.mock.calls.some(([url]) => url.includes("/artifacts/"))).toBe(false);
  fireEvent.click(read);
  expect(await right.findByText("large artifact text")).toBeVisible();
});

it("rechecks only the outdated projection without reading a newly confirmed comparison attachment", async () => {
  const run = structuredClone(runFixture);
  run.status = "cancelled";
  run.evidence[2].status = "succeeded";
  const reference = { $artifact: { digest: `sha256:${"a".repeat(64)}`, sizeBytes: 70000, mediaType: "text/plain" } };
  run.evidence[2].output = reference;
  const current: Partial<RunResult> = {
    status: run.status, contentStatus: "not_available", body: null, readUnknownEvidenceIds: ["tool-1"],
  };
  const { fetch } = mount(current, "left=left&right=right&leftSection=body&rightSection=artifact:0:0", undefined, run);
  const side = within(await screen.findByRole("region", { name: "右侧结果" }));
  const refresh = await side.findByRole("button", { name: "重新核对右侧结果" });
  expect(side.queryByText(/此运行没有可比较的确认正文/)).not.toBeInTheDocument();
  current.readUnknownEvidenceIds = [];
  current.attachments = [{ kind: "artifact", label: "迟到的服务附件", evidenceId: "tool-1", reference }];
  current.contentStatus = "partial";
  fireEvent.click(refresh);
  const open = await side.findByRole("button", { name: "读取右侧所选附件" });
  expect(fetch.mock.calls.filter(([url]) => url.endsWith("/right/result"))).toHaveLength(2);
  expect(fetch.mock.calls.filter(([url]) => url.endsWith("/left/result"))).toHaveLength(1);
  expect(fetch.mock.calls.some(([url]) => url.includes("/artifacts/"))).toBe(false);
  fireEvent.click(open);
  expect(await side.findByText("large artifact text")).toBeVisible();
});

it("reports an empty comparison when the frozen presentation excludes the only attachment", async () => {
  const reference = { $artifact: { digest: `sha256:${"f".repeat(64)}`, sizeBytes: 100000, mediaType: "text/plain" } };
  const run = structuredClone(runFixture);
  run.status = "failed";
  run.evidence[2].status = "succeeded";
  run.evidence[2].output = reference;
  run.spec.definition.workflows.main.presentation = { version: "signaldeck.presentation/1", sections: [] };
  const { fetch } = mount({
    status: run.status, contentStatus: "partial", body: null,
    attachments: [{ kind: "artifact", label: "服务附件", evidenceId: "tool-1", reference }],
  }, "left=left&right=right&leftSection=body&rightSection=artifact:0:0", undefined, run);
  const right = within(await screen.findByRole("region", { name: "右侧结果" }));
  expect(await right.findByText(/此运行没有可比较的确认正文/)).toBeVisible();
  expect(right.queryByRole("button", { name: /附件/ })).not.toBeInTheDocument();
  expect(fetch.mock.calls.some(([url]) => url.includes("/artifacts/"))).toBe(false);
});

it("pins a running comparison opened by position through polling and reopening the link", async () => {
  const first = { kind: "value" as const, label: "较早的步骤", value: "原有业务内容", evidenceId: "first" };
  const later = { ...first, label: "较新的步骤", value: "新确认的业务内容", evidenceId: "later" };
  const { router, updateRight, unmount } = mount({ status: "running", body: null, sections: [first] }, "left=left&right=right&leftSection=body&rightSection=section:0");
  const right = within(await screen.findByRole("region", { name: "右侧结果" }));
  expect(await right.findByText(first.value)).toBeVisible();
  const finished = { status: "succeeded" as const, body: null, sections: [later, first] };
  await updateRight(finished);
  await waitFor(() => expect(right.queryByText(/执行尚未结束/)).not.toBeInTheDocument());
  expect(right.getByRole("combobox", { name: "右侧确认内容" })).toHaveTextContent(first.label);
  expect(right.getByText(first.value)).toBeVisible();
  expect(right.queryByText(later.value)).not.toBeInTheDocument();
  const search = router.state.location.search.slice(1);
  expect(decodeURIComponent(search)).not.toMatch(/较早的步骤|原有业务内容/);
  unmount();
  mount(finished, search);
  const reopened = within(await screen.findByRole("region", { name: "右侧结果" }));
  expect(await reopened.findByText(first.value)).toBeVisible();
});

it.each([true, false])("keeps a position's first source while waiting to verify mixed content (declared: %s)", async (declared) => {
  let resolveRun!: (run: typeof runFixture) => void;
  const details = new Promise<typeof runFixture>((resolve) => { resolveRun = resolve; });
  const first = { kind: "value" as const, label: "步骤结果", value: "最早确认的正文", nodeId: "answer", evidenceId: "node-1" };
  const later = { kind: "value" as const, label: "任务结果", value: "稍后确认的正文" };
  const reference = { $artifact: { digest: `sha256:${"a".repeat(64)}`, mediaType: "application/json", sizeBytes: 100000 } };
  const attachments = [{ kind: "artifact" as const, label: "服务附件", reference, evidenceId: "tool-1", nodeId: "answer" }];
  const run = structuredClone(runFixture);
  run.status = "succeeded";
  run.output = later.value;
  run.evidence[0].status = "succeeded";
  run.evidence[0].output = first.value;
  run.evidence[2].status = "succeeded";
  run.evidence[2].output = reference;
  run.spec.definition.workflows.main.outputMapping = { value: later.value };
  if (declared) run.spec.definition.workflows.main.presentation = {
    version: "signaldeck.presentation/1", sections: [
      { kind: "value", label: later.label, ref: "workflow.output" },
      { kind: "value", label: first.label, ref: "nodes.answer.output" },
    ],
  };
  const { router, fetch, updateRight, unmount } = mount({ status: "running", body: null, sections: [first], attachments },
    "left=left&right=right&leftSection=body&rightSection=section:0", undefined, details);
  const right = within(await screen.findByRole("region", { name: "右侧结果" }));
  expect(await right.findByText("正在准备附件内容…")).toBeVisible();
  expect(right.queryByText(first.value)).not.toBeInTheDocument();
  const finished = { status: "succeeded" as const, body: null, sections: [later, first], attachments };
  await updateRight(finished);
  await waitFor(() => expect(right.queryByText(/执行尚未结束/)).not.toBeInTheDocument());
  expect(right.queryByText(later.value)).not.toBeInTheDocument();
  const position = () => new URLSearchParams(router.state.location.search).get("rightSection");
  expect(position()).toBe("section:0");
  resolveRun(run);
  await waitFor(() => expect(right.queryByText("正在准备附件内容…")).not.toBeInTheDocument());
  if (!declared) {
    expect(right.getByText(/请重新选择/)).toBeVisible();
    expect(right.queryByText(first.value)).not.toBeInTheDocument();
    expect(right.queryByText(later.value)).not.toBeInTheDocument();
    expect(position()).toBe("section:0");
    fireEvent.keyDown(right.getByRole("combobox", { name: "右侧确认内容" }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: later.label }));
  }
  const selected = declared ? first : later;
  expect(right.getByText(selected.value)).toBeVisible();
  expect(right.queryByText(declared ? later.value : first.value)).not.toBeInTheDocument();
  await waitFor(() => expect(position()).not.toBe("section:0"));
  expect(fetch.mock.calls.some(([url]) => url.includes("/artifacts/"))).toBe(false);
  const search = router.state.location.search.slice(1);
  unmount();
  mount(finished, search, undefined, run);
  const reopened = within(await screen.findByRole("region", { name: "右侧结果" }));
  expect(await reopened.findByText(selected.value)).toBeVisible();
});

it("does not replace a navigation already opening when the compared section arrives", async () => {
  let finishPage!: () => void;
  let finishRead!: () => void;
  const page = new Promise<void>((resolve) => { finishPage = resolve; });
  const read = new Promise<void>((resolve) => { finishRead = resolve; });
  const response = (value: unknown) => new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.endsWith("/right/result")) {
      await read;
      return response({ ...base, runId: "right", status: "running", body: null, sections: [
        { kind: "value", label: "已完成步骤", evidenceId: "node-1", value: "稍后到达的结果" },
      ] });
    }
    if (url.includes("/runs?")) return response({ items: [], total: 0 });
    if (url.endsWith("/reuse")) return response({ parameters: null });
    return response(url.endsWith("/result") ? base : runFixture);
  }));
  const router = createMemoryRouter([
    { path: "/runs/compare", element: <ResultComparePage /> },
    { path: "/runs", lazy: async () => { await page; return { element: <p>结果列表</p> }; } },
  ], { initialEntries: ["/runs/compare?left=left&right=right&leftSection=body&rightSection=section:0"] });
  render(<QueryClientProvider client={new QueryClient()}><RouterProvider router={router} /></QueryClientProvider>);
  fireEvent.click(await screen.findByRole("link", { name: "全部结果" }));
  await waitFor(() => expect(router.state.navigation.location?.pathname).toBe("/runs"));
  finishRead();
  const right = within(screen.getByRole("region", { name: "右侧结果" }));
  await right.findByText("稍后到达的结果");
  expect(router.state.navigation.location?.pathname).toBe("/runs");
  finishPage();
  expect(await screen.findByText("结果列表")).toBeVisible();
});

it.each([false, true])("only trusts a section position among attachments when the workflow declares the sections (declared: %s)", async (declared) => {
  const run = structuredClone(runFixture);
  const section = { kind: "value" as const, label: "步骤摘要", value: "仅此步骤的内容", evidenceId: "node-1" };
  const reference = { $artifact: { digest: `sha256:${"a".repeat(64)}`, mediaType: "application/json", sizeBytes: 100000 } };
  run.status = "succeeded";
  run.output = reference;
  run.evidence[0].status = "succeeded";
  run.evidence[0].output = section.value;
  if (declared) run.spec.definition.workflows.main.presentation = {
    version: "signaldeck.presentation/1", sections: [{ kind: "value", label: section.label, ref: "nodes.answer.output" }],
  };
  const mixed = { body: null, sections: [section], attachments: [{ kind: "artifact" as const, label: "任务附件", reference }] };
  const { router, unmount, fetch } = mount(mixed, "left=left&right=right&leftSection=body&rightSection=section:0", undefined, run);
  const right = within(await screen.findByRole("region", { name: "右侧结果" }));
  const field = await right.findByRole("combobox", { name: "右侧确认内容" });
  await waitFor(() => expect(right.queryByText("正在准备附件内容…")).not.toBeInTheDocument());
  if (!declared) {
    // The full output used to occupy this position; it is now an attachment.
    expect(field).not.toHaveTextContent(section.label);
    expect(right.queryByText(section.value)).not.toBeInTheDocument();
    expect(right.getByText(/请重新选择/)).toBeVisible();
    fireEvent.keyDown(field, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: section.label }));
  }
  expect(await right.findByText(section.value)).toBeVisible();
  expect(fetch.mock.calls.some(([url]) => url.includes("/artifacts/"))).toBe(false);
  const search = router.state.location.search.slice(1);
  unmount();
  mount(mixed, search, undefined, run);
  const reopened = within(await screen.findByRole("region", { name: "右侧结果" }));
  expect(await reopened.findByText(section.value)).toBeVisible();
});

it("never displays a late attachment read under a newly selected source", async () => {
  const attachment = (label: string, digit: string) => ({
    kind: "artifact" as const, label, reference: { $artifact: { digest: `sha256:${digit.repeat(64)}`, mediaType: "text/plain", sizeBytes: 100000 } },
  });
  const first = { ...attachment("步骤附件", "a"), evidenceId: "node-1" };
  const later = attachment("结果附件", "b");
  let release!: () => void;
  const read = vi.fn(async (url: string) => {
    if (url.includes("a".repeat(64))) {
      await new Promise<void>((resolve) => { release = resolve; });
      return new Response("原附件正文");
    }
    return new Response("新附件正文");
  });
  const { updateRight } = mount({ status: "running", body: null, attachments: [first] }, "left=left&right=right&leftSection=body", read);
  const right = within(await screen.findByRole("region", { name: "右侧结果" }));
  const field = await right.findByRole("combobox", { name: "右侧确认内容" });
  fireEvent.keyDown(field, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: /步骤附件/ }));
  fireEvent.click(await right.findByRole("button", { name: "读取右侧所选附件" }));
  expect(read).toHaveBeenCalledOnce();
  await updateRight({ status: "succeeded", attachments: [later, first] });
  await waitFor(() => expect(right.queryByText(/执行尚未结束/)).not.toBeInTheDocument());
  expect(field).toHaveTextContent("步骤附件");
  fireEvent.keyDown(field, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: /结果附件/ }));
  const readNext = await right.findByRole("button", { name: "读取右侧所选附件" });
  fireEvent.click(readNext);
  expect(await right.findByText("新附件正文")).toBeVisible();
  await act(async () => {
    release();
    await read.mock.results[0].value;
  });
  expect(right.getByText("新附件正文")).toBeVisible();
  expect(right.queryByText("原附件正文")).not.toBeInTheDocument();
  fireEvent.keyDown(field, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: /步骤附件/ }));
  expect(await right.findByText("原附件正文")).toBeVisible();
  expect(right.queryByText("新附件正文")).not.toBeInTheDocument();
  expect(read).toHaveBeenCalledTimes(2);
});
it("does not open a different attachment in place of an unavailable link", async () => {
  const tool = {
    kind: "artifact" as const, label: "服务附件", evidenceId: "tool-1",
    reference: { $artifact: { digest: `sha256:${"a".repeat(64)}`, mediaType: "application/json", sizeBytes: 100000 } },
  };
  const { fetch, updateRight } = mount({ status: "running", body: null, attachments: [tool] }, "left=left&right=right&leftSection=body&rightSection=artifact:0:0");
  const right = within(await screen.findByRole("region", { name: "右侧结果" }));
  await right.findByRole("button", { name: "重新核对右侧附件来源" });
  expect(right.queryByText(/此运行没有可比较的确认正文/)).not.toBeInTheDocument();
  await waitFor(() => expect(right.queryByText("正在准备附件内容…")).not.toBeInTheDocument());
  expect(right.queryByRole("button", { name: "读取右侧所选附件" })).not.toBeInTheDocument();
  const final = { kind: "artifact" as const, label: "结果附件", reference: tool.reference };
  await updateRight({ status: "succeeded", attachments: [final, tool] });
  const field = await right.findByRole("combobox", { name: "右侧确认内容" });
  expect(field).not.toHaveTextContent(final.label);
  expect(right.getByText(/原先选择的内容暂时无法读取/)).toBeVisible();
  expect(right.queryByRole("button", { name: "读取右侧所选附件" })).not.toBeInTheDocument();
  expect(fetch.mock.calls.some(([url]) => url.includes("/artifacts/"))).toBe(false);
});
it("keeps empty results honest and uses explicit generic JSON section selection", async () => {
  const { router } = mount({ body: null, sections: [{ kind: "value", label: "任意输出", value: { alien: "# literal" } }] }, "left=left&right=right");
  const select = await screen.findByRole("combobox", { name: "右侧确认内容" });
  fireEvent.keyDown(select, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: "任意输出" }));
  expect(router.state.location.search).toContain("rightSection=section%3A0");
  expect(screen.getByText(/"alien": "# literal"/)).toBeVisible();
  expect(screen.queryByRole("heading", { name: "literal" })).not.toBeInTheDocument();
  expect(screen.getByText(/请选择两侧确认内容/)).toBeVisible();
});

it("selects a known result from server history without requiring its ID to be remembered", async () => {
  const { router } = mount({}, "left=left");
  fireEvent.click(await screen.findByRole("button", { name: "将 最近结果 选为右侧" }));
  expect(screen.queryByLabelText("右侧运行 ID")).not.toBeInTheDocument();
  expect(screen.getByRole("region", { name: "右侧已选结果" })).not.toHaveTextContent("right");
  fireEvent.click(screen.getByRole("button", { name: "比较所选结果" }));
  expect(router.state.location.search).toBe("?left=left&right=right");
});

it("pages through server history one page at a time", async () => {
  const offsets: string[] = [];
  let release = () => {};
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const offset = new URL(url, "http://localhost").searchParams.get("offset") ?? "";
    offsets.push(offset);
    if (offset !== "0") await new Promise<void>((resolve) => { release = resolve; });
    const items = Array.from({ length: 10 }, (_, index) => ({ id: `run-${Number(offset) + index}`, title: `结果 ${Number(offset) + index + 1}`, status: "succeeded", createdAt: base.createdAt }));
    return new Response(JSON.stringify({ items, total: 30, limit: 10, offset: Number(offset), snapshotAt: base.createdAt }), { headers: { "content-type": "application/json" } });
  }));
  const router = createMemoryRouter([{ path: "/runs/compare", element: <ResultComparePage /> }], { initialEntries: ["/runs/compare"] });
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RouterProvider router={router} /></QueryClientProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "下一页结果" }));
  // The next page cannot be requested again from rows that are still on screen.
  expect(await screen.findByText("正在读取结果记录…")).toBeVisible();
  expect(screen.queryByRole("button", { name: "下一页结果" })).not.toBeInTheDocument();
  release();
  expect(await screen.findByRole("button", { name: "将 结果 11 选为左侧" })).toBeVisible();
  expect(offsets).toEqual(["0", "10"]);
});

it("retains an earlier source selection when equal generic sections are grouped", async () => {
  const { router } = mount({ body: null, sections: [
    { kind: "value", label: "任务结果", value: "same body" },
    { kind: "value", label: "已完成步骤", value: "same body", evidenceId: "right-source", nodeId: "answer" },
  ] }, "left=left&right=right&leftSection=body&rightSection=section:1");
  expect(await screen.findByText(/所选正文相同/)).toBeVisible();
  const source = await screen.findByRole("link", { name: "查看已完成步骤" });
  expect(source).toHaveAttribute("href", "/runs/right?tab=evidence&target=right-source");
  expect(screen.getByRole("combobox", { name: "右侧确认内容" })).toHaveTextContent("任务结果");
  expect(router.state.location.search).toContain("rightSection=section:1");
});

it("shows each side's creation and completion times in local time", async () => {
  mount();
  const left = within(await screen.findByRole("region", { name: "左侧结果" }));
  expect(await left.findByText(`创建：${new Date(base.createdAt).toLocaleString()} · 完成：${new Date(base.finishedAt!).toLocaleString()}`)).toBeVisible();
  expect(screen.queryByText(new RegExp(`${base.createdAt}|${base.finishedAt}`))).not.toBeInTheDocument();
});
