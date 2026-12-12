import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { RunPage } from "./runs";
import { runFixture } from "./fixtures";

afterEach(() => vi.unstubAllGlobals());
it("opens an exact source operation through a readable link without showing execution envelopes", async () => {
  const run = structuredClone(runFixture);
  run.spec.definition.agents.assistant.name = "整理资料";
  run.evidence[2].output = { rawApiKey: "internal-response" };
  run.evidence[2].metadata = { storagePath: "/private/runtime/operation", apiResponse: { headers: "raw-headers" } };
  run.evidence[2].errorCode = "effect_unconfirmed";
  run.hasUnknownEffects = true;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith("/result") ? {
    runId: run.id, sections: [], attachments: [], freshness: [], status: "running", contentStatus: "unknown", unknownEvidenceIds: ["tool-1"],
  } : run), { headers: { "content-type": "application/json" } })));
  const router = createMemoryRouter([{ path: "/runs/:runId", element: <RunPage /> }], { initialEntries: ["/runs/run-1?tab=evidence&operation=operation-stable"] });
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RouterProvider router={router} /></QueryClientProvider>);
  const selected = await screen.findByRole("region", { name: "所选操作详情" });
  expect(within(selected).getByRole("heading", { name: "服务操作 1" })).toBeVisible();
  expect(await within(selected).findByText(/尚未确认是否产生了外部更改/)).toBeVisible();
  expect(within(selected).queryByText(/执行失败|具体原因未知/)).not.toBeInTheDocument();
  expect(screen.getByText("保存状态待核实")).toBeVisible();
  for (const tab of ["步骤进度", "本次设置", "资料与附件", "执行过程"]) {
    fireEvent.mouseDown(screen.getByRole("tab", { name: tab }), { button: 0, ctrlKey: false });
    expect(document.body.textContent).not.toMatch(/run-1|operation-stable|sha256:|rawApiKey|internal-response|private\/runtime|raw-headers/);
  }
});


function mountRun(run: typeof runFixture, sections: import("@/lib/types/result").ResultSection[] = [], search = "tab=evidence&target=node-1", errorCode?: string, readUnknownEvidenceIds: string[] = []) {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith("/result") ? { runId: run.id, sections, attachments: [], freshness: [], status: run.status, contentStatus: "available", errorCode: errorCode ?? run.errorCode, unknownEvidenceIds: [], readUnknownEvidenceIds } : run), { headers: { "content-type": "application/json" } })));
  const router = createMemoryRouter([{ path: "/runs/:runId", element: <RunPage /> }], { initialEntries: [`/runs/run-1?${search}`] });
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RouterProvider router={router} /></QueryClientProvider>);
  return router;
}
it.each([true, false])("shows the participating assistant's frozen limits (overridden: %s)", async (overridden) => {
  const run = structuredClone(runFixture);
  const assistant = run.spec.definition.agents.assistant;
  assistant.budget = { maxTokens: 321, maxToolCalls: 7, maxParallelTools: 2, deadlineSeconds: 45 };
  run.spec.definition.agents.unused = { ...assistant, name: "另一个流程的助手" };
  if (overridden) run.spec.effectiveAgentBudgets = {
    assistant: { maxTokens: 987, maxToolCalls: 13, maxParallelTools: 4, deadlineSeconds: 86 },
  };
  mountRun(run, [], "tab=snapshot");
  const budgets = await screen.findByRole("region", { name: "模型使用限制" });
  expect(budgets).toHaveTextContent("本次冻结的用量与时间限制");
  expect(budgets).not.toHaveTextContent("另一个流程的助手");
  expect(budgets).toHaveTextContent(overridden ? "987" : "321");
  if (overridden) expect(budgets).not.toHaveTextContent("321");
  const limits = overridden
    ? "最多使用服务 13 次；同时处理上限 4 次；最长处理 86 秒。"
    : "最多使用服务 7 次；同时处理上限 2 次；最长处理 45 秒。";
  expect(screen.getByText(limits)).toBeVisible();
});

it("reports actual assistant attempts instead of counting the step or network records", async () => {
  const run = structuredClone(runFixture);
  run.evidence[1].status = "failed";
  run.evidence.push({ ...run.evidence[1], id: "agent-2", status: "running", attempt: 2 });
  run.evidence.push({ ...run.evidence[2], id: "network", kind: "attempt", parentId: "tool-1", attempt: 3 });
  run.spec.plan.nodeOrder.push("unused");
  run.evidence.push({ ...run.evidence[0], id: "skipped", nodeId: "unused", status: "skipped" });
  mountRun(run, [], "tab=graph");
  const steps = within(await screen.findByRole("list", { name: "任务步骤" })).getAllByRole("listitem");
  expect(steps[0]).toHaveTextContent("已尝试 2 次");
  expect(steps[1]).toHaveTextContent("已尝试 0 次");
  fireEvent.click(within(steps[0]).getByRole("button"));
  const selected = await screen.findByRole("region", { name: "所选操作详情" });
  expect(selected).toHaveTextContent("已尝试 2 次");
});

it.each(["node-1", "agent-1"])("does not describe a projected read-only uncertainty as a write: %s", async (id) => {
  const run = structuredClone(runFixture);
  run.evidence = run.evidence.slice(0, 2).map((item) => ({ ...item, status: "unknown" }));
  run.hasUnknownResults = true;
  mountRun(run, [], `tab=evidence&target=${id}`, undefined, ["node-1", "agent-1"]);
  const selected = await screen.findByRole("region", { name: "所选操作详情" });
  expect(await within(selected).findByText(/这次读取或生成尚未得到确认/)).toBeVisible();
  expect(selected).not.toHaveTextContent("外部更改");
});

it("does not promote a lost transport response into an unresolved logical write", async () => {
  const run = structuredClone(runFixture);
  run.evidence.push({ ...run.evidence[2], id: "attempt", kind: "attempt", parentId: "tool-1" });
  run.evidence[2].status = "succeeded";
  mountRun(run, [], "tab=evidence&target=attempt");
  const selected = await screen.findByRole("region", { name: "所选操作详情" });
  expect(selected).toHaveTextContent("以所属操作的最终状态为准");
  expect(selected).not.toHaveTextContent("外部更改");
});

it.each([true, false])("uses a frozen business title or effect label instead of protocol documentation: title=%s", async (titled) => {
  const run = structuredClone(runFixture);
  const toolId = "example/notes/search";
  run.evidence[2].toolId = toolId;
  run.spec.definition.agents.assistant.tools = [toolId];
  run.spec.pluginReleases = [{ tools: [{ toolId, effect: "read", description: "includeDerived sourceNoteIds literal protocol implementation", inputSchema: titled ? { type: "object", title: "查找笔记" } : { type: "object" } }] }];
  mountRun(run, [], "tab=evidence&target=tool-1");
  const label = titled ? "查找笔记" : "读取资料 1";
  const detail = await screen.findByRole("region", { name: "所选操作详情" });
  expect(within(detail).getByRole("heading", { name: label })).toBeVisible();
  expect(document.body.textContent).not.toMatch(/includeDerived|sourceNoteIds|literal protocol/);
  fireEvent.mouseDown(screen.getByRole("tab", { name: "本次设置" }), { button: 0, ctrlKey: false });
  expect(await screen.findByText(`${label} · 只读`)).toBeVisible();
  expect(document.body.textContent).not.toMatch(/includeDerived|sourceNoteIds|literal protocol/);
});
it("inspects frozen input sources and confirmed upstream content without showing intermediate API values", async () => {
  const run = structuredClone(runFixture);
  const original = "用户原始代码：schema.sourceNoteIds = 42;";
  run.spec.parameters = { text: original };
  run.spec.definition.workflows.main.inputSchema = { type: "object", properties: { text: { type: "string", title: "原文" } } };
  run.spec.definition.agents.reader = { ...run.spec.definition.agents.assistant, name: "查找资料" };
  run.spec.definition.agents.assistant.name = "整理资料";
  run.spec.definition.agents.assistant.inputSchema = { type: "object", properties: { priorNotes: { type: "object" }, text: { type: "string", title: "待整理原文" } } };
  run.spec.definition.workflows.main.nodes.lookup = { uses: "reader", inputMapping: { ref: "workflow.input" } };
  run.spec.definition.workflows.main.nodes.answer.inputMapping = { object: { priorNotes: { ref: "nodes.lookup.output" }, text: { ref: "workflow.input.text" } } };
  run.spec.plan.nodeOrder = ["lookup", "answer"];
  run.spec.plan.dependencies = { lookup: [], answer: ["lookup"] };
  run.evidence[0].input = { priorNotes: { sourceNoteIds: ["middle-api-id"], storedPath: "/private/intermediate" }, text: original };
  run.evidence.unshift({ ...run.evidence[0], id: "lookup-evidence", nodeId: "lookup", status: "succeeded", input: run.spec.parameters, output: { sourceNoteIds: ["middle-api-id"] } });
  mountRun(run, [{ kind: "markdown", label: "相关资料", value: "经确认的来源正文", nodeId: "lookup", evidenceId: "lookup-evidence" }]);
  const sources = await screen.findByRole("region", { name: "步骤的信息来源" });
  expect(within(sources).getByText("用户填写的信息 › 原文")).toBeVisible();
  expect(document.body.textContent).not.toMatch(/priorNotes|middle-api-id|private\/intermediate/);
  expect(screen.queryByText(original)).not.toBeInTheDocument();
  fireEvent.click(await screen.findByRole("link", { name: "查看查找资料的已确认内容" }));
  expect(await screen.findByText("经确认的来源正文")).toBeVisible();
  expect(document.body.textContent).not.toMatch(/priorNotes|middle-api-id|private\/intermediate/);
  fireEvent.click(screen.getByRole("link", { name: "查看本次填写的信息" }));
  expect(await screen.findByText(original)).toBeVisible();
  expect(document.body.textContent).not.toMatch(/priorNotes|middle-api-id|private\/intermediate/);
});


it("opens a confirmed upstream attachment from the failed step without reading it automatically", async () => {
  const run = structuredClone(runFixture);
  run.status = "failed";
  const reference = { $artifact: { digest: `sha256:${"a".repeat(64)}`, mediaType: "application/json", sizeBytes: 100000 } };
  run.spec.definition.agents.reader = { ...run.spec.definition.agents.assistant, name: "查找资料" };
  run.spec.definition.workflows.main.nodes.lookup = { uses: "reader", inputMapping: { ref: "workflow.input" } };
  run.spec.definition.workflows.main.nodes.answer.inputMapping = { ref: "nodes.lookup.output" };
  run.spec.plan.nodeOrder = ["lookup", "answer"];
  run.spec.plan.dependencies = { lookup: [], answer: ["lookup"] };
  run.evidence = [
    { ...run.evidence[0], status: "failed" },
    { ...run.evidence[1], status: "failed" },
    { ...run.evidence[2], status: "succeeded", output: reference },
    { ...run.evidence[0], id: "lookup-evidence", nodeId: "lookup", status: "succeeded", output: reference },
  ];
  const result = { runId: run.id, status: "failed", contentStatus: "partial", sections: [], attachments: [
    { kind: "artifact", label: "其他步骤的附件", nodeId: "answer", evidenceId: "tool-1", reference },
    { kind: "artifact", label: "查找资料的附件", nodeId: "lookup", evidenceId: "lookup-evidence", reference },
  ] };
  const fetch = vi.fn(async (url: string) => new Response(JSON.stringify(
    url.includes("/artifacts/") ? { text: "步骤确认内容" } : url.endsWith("/result") ? result : run,
  ), { headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetch);
  const router = createMemoryRouter([{ path: "/runs/:runId", element: <RunPage /> }], {
    initialEntries: ["/runs/run-1?tab=evidence&target=node-1&history=status%3Dfailed"],
  });
  render(<QueryClientProvider client={new QueryClient()}><RouterProvider router={router} /></QueryClientProvider>);
  fireEvent.click(await screen.findByRole("link", { name: "查看查找资料的已确认内容" }));
  fireEvent.click(await screen.findByRole("link", { name: "查看查找资料的附件" }));
  const read = await screen.findByRole("button", { name: "阅读附件正文" });
  expect(screen.queryByText("其他步骤的附件")).not.toBeInTheDocument();
  expect(new URLSearchParams(router.state.location.search).get("history")).toBe("status=failed");
  expect(fetch.mock.calls.some(([url]) => url.includes("/artifacts/"))).toBe(false);
  fireEvent.click(read);
  expect(await screen.findByText("步骤确认内容")).toBeVisible();
  fireEvent.click(screen.getByRole("link", { name: "查看全部附件" }));
  expect(await screen.findByText("其他步骤的附件")).toBeVisible();
  expect(screen.getAllByText("步骤确认内容")).toHaveLength(1);
});

it("uses the projected known failure in the execution header while leaving the model reply unpromoted", async () => {
  const run = structuredClone(runFixture);
  run.status = "failed";
  run.errorCode = "workflow_nodes_failed";
  run.evidence[0].status = "failed";
  run.evidence[0].errorCode = "agent_output_invalid";
  run.evidence[1].status = "failed";
  run.evidence[1].errorCode = "agent_output_invalid";
  run.evidence[2].kind = "model";
  run.evidence[2].status = "succeeded";
  run.evidence[2].output = "unconfirmed raw reply";
  mountRun(run, [], "tab=evidence&target=node-1", "agent_output_invalid");
  await screen.findByRole("region", { name: "所选操作详情" });
  await waitFor(() => expect(screen.getAllByText("模型没有按任务要求提供可用结果。可以重试，或检查助手的结果要求。")).toHaveLength(2));
  expect(screen.queryByText(/具体原因未知/)).not.toBeInTheDocument();
  expect(screen.queryByText("unconfirmed raw reply")).not.toBeInTheDocument();
});

it.each([
  ["failed", "执行失败", "danger"],
  ["timed_out", "执行超时", "danger"],
  ["unknown", "结果未确认", "warning"],
  ["succeeded", "已完成", "success"],
] as const)("keeps %s step and operation status tones consistent", async (status, label, tone) => {
  const run = structuredClone(runFixture);
  run.evidence[0].status = status;
  run.evidence[1].status = status;
  mountRun(run, [], "tab=graph");
  const steps = await screen.findByRole("list", { name: "任务步骤" });
  expect(within(steps).getByText(label)).toHaveAttribute("data-tone", tone);
  fireEvent.mouseDown(screen.getByRole("tab", { name: "执行过程" }), { button: 0, ctrlKey: false });
  const evidence = screen.getByLabelText("步骤与服务操作");
  for (const badge of within(evidence).getAllByText(label)) {
    expect(badge).toHaveAttribute("data-tone", tone);
  }
});
