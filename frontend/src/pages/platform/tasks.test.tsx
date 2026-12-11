import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TaskPage, TasksPage } from "./tasks";
import { ApiRequestError } from "@/lib/api-client";
import type { ReuseInput, TaskPreset } from "@/lib/types/task-experience";
import type { Json, JsonObject } from "@/lib/types/workflow-platform";
import { stubInsecureContext } from "@/test/insecure-context";
const mocks = vi.hoisted(() => ({
  saveDraft: vi.fn(),
  getDraft: vi.fn(),
  prepare: vi.fn(),
  launch: vi.fn(),
  save: vi.fn(),
  expert: false,
  hash: 0,
  historical: undefined as ReuseInput | undefined,
  preset: undefined as TaskPreset | undefined,
  schema: undefined as JsonObject | undefined,
  packagesError: undefined as unknown,
  presetsError: undefined as unknown,
}));
vi.mock("@/lib/api/task-drafts", () => ({
  taskDraftApi: { list: async () => ({ items: [] }), get: (id: string) => mocks.getDraft(id), save: (input: unknown) => mocks.saveDraft(input), delete: async () => undefined },
}));
vi.mock("@/hooks/use-display-mode", () => ({
  useDisplayMode: () => ({ expert: mocks.expert }),
}));
vi.mock("@/hooks/use-results", () => ({
  useResultHistory: () => ({ data: { items: [] } }),
}));
vi.mock("@/hooks/use-workflow-platform", () => ({
  usePackages: () => mocks.packagesError ? { data: undefined, error: mocks.packagesError, isPending: false, refetch: () => undefined } : ({
    data: {
      items: [
        {
          key: "task-form-fixture",
          packageHash: `test-${mocks.hash}`,
          definition: {
            metadata: { key: "task-form-fixture", name: "Notes" },
            workflows: {
              capture: {
                name: "保存原文",
                presentation: { version: "signaldeck.presentation/1", inputHints: [{ref: "workflow.input.text", control: "textarea"}] },
                inputSchema: mocks.schema ?? {
                  type: "object",
                  properties: {
                    title: { type: "string", title: "标题", minLength: 1 },
                    text: { type: "string", title: "原文" },
                  },
                  required: ["title", "text"],
                },
              },
            },
          },
        },
      ],
    },
  }),
  useResources: () => ({ data: { items: [] } }),
  usePlugins: () => ({ data: { items: [] } }),
  usePlatformMutations: () => ({ saveResource: { mutateAsync: vi.fn() } }),
}));
vi.mock("@/lib/api/task-experience", () => ({
  taskExperienceApi: { prepare: (input: unknown) => mocks.prepare(input) },
}));
vi.mock("@/hooks/use-task-experience", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/hooks/use-task-experience")>(),
  useTaskPresets: () => mocks.presetsError
    ? { data: undefined, error: mocks.presetsError, isPending: false, refetch: () => undefined }
    : { data: { items: mocks.preset ? [mocks.preset] : [] } },
  useTaskReuse: () => ({ data: mocks.historical }),
  useConnectionPresets: () => ({ data: { items: [] } }),
  useTaskMutations: () => ({
    prepare: { mutateAsync: mocks.prepare },
    launch: { mutateAsync: mocks.launch },
    savePreset: { mutateAsync: mocks.save },
  }),
}));
function CurrentPath() { const location = useLocation(); return <output aria-label="Current route">{location.pathname}{location.search}</output>; }
function Page({ path = "/tasks/new?packageKey=task-form-fixture&workflowKey=capture" }: { path?: string }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } }));
  return (
    <QueryClientProvider client={client}>
    <MemoryRouter
      initialEntries={[
        path,
      ]}
    >
      <CurrentPath />
      {path === "/tasks" ? <TasksPage /> : <TaskPage />}
    </MemoryRouter>
    </QueryClientProvider>
  );
}
beforeEach(() => {
  mocks.hash++;
  mocks.getDraft.mockReset();
  mocks.saveDraft.mockReset().mockImplementation(async (input) => {
    const saved = { ...input, revision: input.revision + 1, workflow: { name: "保存原文", inputSchema: mocks.schema ?? { type: "object", properties: { title: { type: "string", title: "标题" }, text: { type: "string", title: "原文" } }, required: ["title", "text"] } } };
    mocks.getDraft.mockResolvedValue(saved);
    return saved;
  });
  mocks.expert = false;
  mocks.historical = undefined;
  mocks.preset = undefined;
  mocks.schema = undefined;
  mocks.packagesError = undefined;
  mocks.presetsError = undefined;
  mocks.save.mockReset().mockResolvedValue({});
  mocks.prepare.mockReset().mockResolvedValue({
    packageHash: `test-${mocks.hash}`,
    ready: true,
    bindingToken: "approved",
    requirements: [],
    issues: [],
    changedBindings: [],
    effectiveSettings: {},
    previousBindings: {},
  });
  mocks.launch.mockReset();
});
afterEach(() => vi.unstubAllGlobals());
it("shows the catalog authoring entry only in expert mode while keeping ordinary tasks", () => {
  const view = render(<Page path="/tasks" />);
  const taskHref = "/tasks/new?packageKey=task-form-fixture&workflowKey=capture";
  expect(screen.getByRole("link", { name: "选择任务" })).toHaveAttribute("href", taskHref);
  expect(screen.queryByRole("link", { name: "全部任务定义与专家制作" })).not.toBeInTheDocument();
  mocks.expert = true;
  view.rerender(<Page path="/tasks" />);
  expect(screen.getByRole("link", { name: "全部任务定义与专家制作" })).toHaveAttribute("href", "/workflow-packages");
  expect(screen.getByRole("link", { name: "选择任务" })).toHaveAttribute("href", taskHref);
  mocks.expert = false;
  view.rerender(<Page path="/tasks" />);
  expect(screen.queryByRole("link", { name: "全部任务定义与专家制作" })).not.toBeInTheDocument();
  expect(mocks.prepare).not.toHaveBeenCalled();
  expect(mocks.launch).not.toHaveBeenCalled();
  expect(mocks.save).not.toHaveBeenCalled();
});
it("keeps a customized task discoverable in ordinary mode", () => {
  mocks.schema = {
    type: "object",
    properties: { title: { type: "string" }, text: { type: "string", title: "原文" }, extra: { type: "string" } },
    required: ["title", "text", "extra"],
  };
  render(<Page path="/tasks" />);
  expect(screen.getByRole("link", { name: "选择任务" })).toHaveAttribute("href", "/tasks/new?packageKey=task-form-fixture&workflowKey=capture");
  expect(screen.queryByRole("link", { name: "全部任务定义与专家制作" })).not.toBeInTheDocument();
});
it.each([
  ["tasks", "packagesError", "暂无普通任务"],
  ["saved configurations", "presetsError", "填写任务后，可以选择保存常用输入。无需先保存即可执行。"],
] as const)("offers a retry instead of empty or unmatched lists when %s cannot be read", (_list, failed, empty) => {
  mocks[failed] = new ApiRequestError({ status: 503, code: "unavailable", message: "Catalog unavailable", details: [] });
  render(<Page path="/tasks" />);
  fireEvent.change(screen.getByLabelText("搜索任务或常用配置"), { target: { value: "周报" } });
  expect(screen.getByRole("button", { name: "重试" })).toBeVisible();
  expect(screen.queryByText(empty)).not.toBeInTheDocument();
  expect(screen.queryByText("没有匹配的任务或配置")).not.toBeInTheDocument();
});
it.each([
  [null, { type: ["string", "null"], "x-signaldeck-schema": "signaldeck.schema/2", default: "authored default" }],
  [[], { type: "array", items: { type: "string" } }],
  ["scalar input", { type: "string" }],
  [0, { type: "number" }],
  [false, { type: "boolean" }],
] as [Json, JsonObject][])("restores and saves explicit preset input %j separately from a bookmark", async (parameters, schema) => {
  mocks.expert = true;
  mocks.schema = structuredClone(schema) as JsonObject;
  mocks.preset = {
    id: `preset-${mocks.hash}`,
    name: "可复用业务输入",
    packageKey: "task-form-fixture",
    workflowKey: "capture",
    packageHash: `test-${mocks.hash}`,
    parameters: structuredClone(parameters),
    hasParameters: true,
    isFavorite: false,
    isPinned: false,
    currentPackageHash: `test-${mocks.hash}`,
    needsRevalidation: false,
    validationStatus: "valid",
    validationErrors: [],
  };
  render(<Page path={`/tasks/new?presetId=${mocks.preset.id}`} />);
  expect(screen.queryByRole("tab", { name: /JSON/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByText("保存常用输入或收藏任务（可选）"));
  fireEvent.click(screen.getByRole("button", { name: "更新此配置" }));
  await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
  expect(mocks.save.mock.calls[0][0]).toMatchObject({ parameters, hasParameters: true });
  fireEvent.click(screen.getByRole("button", { name: "仅收藏任务，不保存输入" }));
  await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2));
  expect(mocks.save.mock.calls[1][0]).toMatchObject({ parameters: null, hasParameters: false });
});
it("retains an explicit historical null instead of the current schema default", async () => {
  mocks.expert = true;
  mocks.historical = {
    workflow: { name: "Frozen task", inputSchema: { type: ["string", "null"] }, outputSchema: {}, nodes: {}, outputMapping: {} },
    sourceRunId: "nullable-original",
    packageKey: "nullable-task",
    workflowKey: "main",
    packageHash: "nullable-hash",
    parameters: null,
    inputSchema: { type: ["string", "null"], "x-signaldeck-schema": "signaldeck.schema/2", default: "authored default" },
  };
  render(<Page />);
  expect(screen.queryByLabelText("Parameters JSON")).not.toBeInTheDocument();
  await waitFor(() => expect(mocks.prepare).toHaveBeenCalled());
  expect(mocks.prepare.mock.calls[0][0].parameters).toBeNull();
});
it("shows effective settings automatically and starts with one user action", async () => {
  mocks.launch.mockResolvedValue({ id: "single-action-run" });
  render(<Page />);
  fireEvent.change(screen.getByLabelText("标题"), { target: { value: "一次开始" } });
  fireEvent.change(screen.getByLabelText("原文"), { target: { value: "保留业务原文" } });
  expect(await screen.findByRole("region", { name: "本次有效设置" })).toBeVisible();
  const start = screen.getByRole("button", { name: "开始任务" });
  await waitFor(() => expect(start).toBeEnabled());
  expect(screen.queryByRole("button", { name: "核对连接与本次设置" })).not.toBeInTheDocument();
  expect(mocks.launch).not.toHaveBeenCalled();
  fireEvent.click(start);
  await waitFor(() => expect(mocks.launch).toHaveBeenCalledTimes(1));
  expect(mocks.launch.mock.calls[0][0].parameters).toEqual({ title: "一次开始", text: "保留业务原文" });
});
it("opens a new task over plain HTTP and starts it with generated identities", async () => {
  stubInsecureContext();
  mocks.launch.mockResolvedValue({ id: "plain-http-run" });
  render(<Page />);
  fireEvent.change(screen.getByLabelText("标题"), { target: { value: "局域网访问" } });
  fireEvent.change(screen.getByLabelText("原文"), { target: { value: "保留业务原文" } });
  const start = screen.getByRole("button", { name: "开始任务" });
  await waitFor(() => expect(start).toBeEnabled());
  fireEvent.click(start);
  await waitFor(() => expect(mocks.launch).toHaveBeenCalledTimes(1));
  const version4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  expect(mocks.saveDraft.mock.calls[0][0].id).toMatch(version4);
  expect(mocks.launch.mock.calls[0][0].launchId).toMatch(version4);
});
it("lets experts recheck ready settings without changing the ordinary task input", async () => {
  const view = render(<Page />);
  await prepare();
  mocks.expert = true;
  view.rerender(<Page />);
  const callsBefore = mocks.prepare.mock.calls.length;
  const recheck = screen.getByRole("button", { name: "核对连接与本次设置" });
  expect(recheck).toBeEnabled();
  fireEvent.click(recheck);
  await waitFor(() => expect(mocks.prepare).toHaveBeenCalledTimes(callsBefore + 1));
  await waitFor(() => expect(screen.getByRole("button", { name: "核对连接与本次设置" })).toBeEnabled());
  mocks.expert = false;
  view.rerender(<Page />);
  expect(screen.queryByRole("button", { name: "核对连接与本次设置" })).not.toBeInTheDocument();
  expect(screen.getByLabelText("标题")).toHaveValue("不变的标题");
  expect(screen.getByLabelText("原文")).toHaveValue("原始内容");
  expect(mocks.launch).not.toHaveBeenCalled();
});
it("lets an automatic preparation failure be retried before starting", async () => {
  const prepared = await mocks.prepare();
  mocks.prepare.mockReset().mockRejectedValue(new Error("Preparation unavailable"));
  render(<Page />);
  fireEvent.change(screen.getByLabelText("标题"), { target: { value: "保留标题" } });
  fireEvent.change(screen.getByLabelText("原文"), { target: { value: "保留原文" } });
  expect(await screen.findByText("暂时未能完成操作")).toBeVisible();
  const recheck = screen.getByRole("button", { name: "核对连接与本次设置" });
  expect(recheck).toBeEnabled();
  mocks.prepare.mockResolvedValue(prepared);
  fireEvent.click(recheck);
  expect(await screen.findByRole("region", { name: "本次有效设置" })).toBeVisible();
  await waitFor(() => expect(screen.queryByRole("button", { name: "核对连接与本次设置" })).not.toBeInTheDocument());
  expect(screen.getByLabelText("标题")).toHaveValue("保留标题");
  expect(screen.getByLabelText("原文")).toHaveValue("保留原文");
  expect(mocks.launch).not.toHaveBeenCalled();
});
it("requires visible confirmation for automatically discovered binding changes", async () => {
  const prepared = await mocks.prepare();
  mocks.prepare.mockReset().mockResolvedValue({ ...prepared, changedBindings: ["resources"] });
  mocks.launch.mockResolvedValue({ id: "changed-binding-run" });
  render(<Page />);
  fireEvent.change(screen.getByLabelText("标题"), { target: { value: "核对保存位置" } });
  fireEvent.change(screen.getByLabelText("原文"), { target: { value: "原文" } });
  const confirm = await screen.findByRole("button", { name: "确认变化并开始" });
  expect(screen.getByText("与上次相比，连接或业务范围已变化，请核对后确认开始。")).toBeVisible();
  expect(mocks.launch).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  await waitFor(() => expect(mocks.launch).toHaveBeenCalledTimes(1));
});
it("automatically exposes missing connections without starting or changing input", async () => {
  const prepared = await mocks.prepare();
  mocks.prepare.mockReset().mockResolvedValue({ ...prepared, ready: false, bindingToken: null, issues: ["resource_unavailable"] });
  render(<Page />);
  fireEvent.change(screen.getByLabelText("标题"), { target: { value: "保留标题" } });
  fireEvent.change(screen.getByLabelText("原文"), { target: { value: "保留原文" } });
  expect(await screen.findByText("尚需完成以下准备。填写的业务信息会保留。")).toBeVisible();
  expect(screen.getByRole("button", { name: "核对连接与本次设置" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "开始任务" })).not.toBeInTheDocument();
  expect(screen.getByLabelText("标题")).toHaveValue("保留标题");
  expect(screen.getByLabelText("原文")).toHaveValue("保留原文");
  expect(mocks.launch).not.toHaveBeenCalled();
});
async function prepare() {
  fireEvent.change(screen.getByLabelText("标题"), {
    target: { value: "不变的标题" },
  });
  fireEvent.change(screen.getByLabelText("原文"), {
    target: { value: "原始内容" },
  });
  await waitFor(() => expect(screen.getByRole("button", { name: "开始任务" })).toBeEnabled());
}
it("restores an uncertain submission after remount and retries the same identity without input edits", async () => {
  mocks.launch.mockRejectedValue(new TypeError("Network response lost"));
  const view = render(<Page />);
  await prepare();
  fireEvent.click(screen.getByRole("button", { name: "开始任务" }));
  await screen.findByRole("button", { name: "使用同一请求重试" });
  view.unmount();
  render(<Page />);
  expect(screen.getByRole("button", { name: "使用同一请求重试" })).toBeEnabled();
  expect(screen.getByLabelText("标题")).toBeDisabled();
  expect(screen.getByLabelText("标题")).toHaveValue("不变的标题");
  expect(screen.getByLabelText("原文")).toHaveValue("原始内容");
  fireEvent.click(screen.getByRole("button", { name: "使用同一请求重试" }));
  await waitFor(() => expect(mocks.launch).toHaveBeenCalledTimes(2));
  expect(mocks.launch.mock.calls[0][0]).toEqual(mocks.launch.mock.calls[1][0]);
});
it("keeps business input and draft name through mode switches and editor return", async () => {
  const view = render(<Page />);
  await prepare();
  fireEvent.change(screen.getByLabelText("草稿名称"), { target: { value: "周五继续填写" } });
  mocks.expert = true;
  view.rerender(<Page />);
  expect(screen.queryByRole("tab", { name: /JSON/ })).not.toBeInTheDocument();
  expect(screen.getByLabelText("原文")).toHaveValue("原始内容");
  view.unmount();
  mocks.expert = false;
  render(<Page />);
  expect(screen.getByLabelText("标题")).toHaveValue("不变的标题");
  expect(screen.getByLabelText("草稿名称")).toHaveValue("周五继续填写");
  const refresh = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(refresh);
  expect(refresh.defaultPrevented).toBe(true);
});
it("lets an explicit binding rejection be repaired and prepared again", async () => {
  mocks.launch.mockRejectedValue(
    new ApiRequestError({
      status: 409,
      code: "binding_changed",
      message: "Connections changed",
      details: [],
    }),
  );
  render(<Page />);
  await prepare();
  fireEvent.click(screen.getByRole("button", { name: "开始任务" }));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "核对连接与本次设置" }),
    ).toBeEnabled(),
  );
  expect(screen.getByLabelText("标题")).toBeEnabled();
  expect(
    screen.queryByRole("button", { name: "使用同一请求重试" }),
  ).not.toBeInTheDocument();
  const [pending, released] = mocks.saveDraft.mock.calls.map(([input]) => input);
  expect(pending).toMatchObject({ revision: 0, pending: true, bindingToken: "approved" });
  expect(released).toEqual({ ...pending, revision: 1, pending: false, bindingToken: null });
});
it("keeps a rejected start locked when its pending draft cannot be released", async () => {
  mocks.launch.mockRejectedValue(new ApiRequestError({ status: 409, code: "binding_changed", message: "Connections changed", details: [] }));
  mocks.saveDraft.mockImplementationOnce(mocks.saveDraft.getMockImplementation()!).mockRejectedValueOnce(new TypeError("Release response lost"));
  render(<Page />);
  await prepare();
  fireEvent.click(screen.getByRole("button", { name: "开始任务" }));
  await waitFor(() => expect(mocks.saveDraft).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.getByRole("button", { name: "使用同一请求重试" })).toBeEnabled());
  expect(screen.getByLabelText("标题")).toBeDisabled();
  expect(mocks.launch).toHaveBeenCalledTimes(1);
});

it("preserves explicit false and omitted schema/2 defaults when editing and saving a preset", async () => {
  mocks.schema = {type:"object",properties:{title:{type:"string",title:"标题"},includeRisk:{type:"boolean","x-signaldeck-schema":"signaldeck.schema/2",default:true},reportId:{type:"string","x-signaldeck-schema":"signaldeck.schema/2",default:"suggestion"}},required:["title","includeRisk"]};
  mocks.preset = {id:`exact-${mocks.hash}`,name:"Explicit inputs",executionOptions:{agentBudgets:{writer:{maxTokens:"unlimited",maxOutputTokens:"provider_default"}}},packageKey:"task-form-fixture",workflowKey:"capture",packageHash:`test-${mocks.hash}`,parameters:{title:"old",includeRisk:false},hasParameters:true,isFavorite:false,isPinned:false,currentPackageHash:`test-${mocks.hash}`,needsRevalidation:false,validationStatus:"valid",validationErrors:[]};
  render(<Page path={`/tasks/new?presetId=${mocks.preset.id}`} />);
  fireEvent.change(screen.getByLabelText("标题"),{target:{value:"edited"}});
  fireEvent.click(screen.getByText("保存常用输入或收藏任务（可选）"));
  fireEvent.click(screen.getByRole("button",{name:"更新此配置"}));
  await waitFor(()=>expect(mocks.save).toHaveBeenCalledTimes(1));
  expect(mocks.save.mock.calls[0][0].parameters).toEqual({title:"edited",includeRisk:false});
  expect(mocks.save.mock.calls[0][0].executionOptions).toEqual(mocks.preset.executionOptions);
  await waitFor(()=>expect(mocks.prepare).toHaveBeenCalled());
  expect(mocks.prepare.mock.calls.at(-1)![0].parameters).toEqual({title:"edited",includeRisk:false});
  expect(mocks.prepare.mock.calls.at(-1)![0].executionOptions).toEqual(mocks.preset.executionOptions);
});

it("commits pending identity before launch and restores it after a lost response in a new editor", async () => {
  const executionOptions = { agentBudgets: { writer: { maxTokens: "unlimited" as const, maxOutputTokens: "provider_default" as const } } };
  mocks.preset = { id: `pending-budget-${mocks.hash}`, name: "Budget", packageKey: "task-form-fixture", workflowKey: "capture", packageHash: `test-${mocks.hash}`, parameters: { title: "标题", text: "原文" }, executionOptions, hasParameters: true, isFavorite: false, isPinned: false, currentPackageHash: `test-${mocks.hash}`, needsRevalidation: false, validationStatus: "valid", validationErrors: [] };
  let stored: Record<string, unknown> | undefined;
  mocks.saveDraft.mockImplementation(async (input) => {
    stored = { ...input, revision: input.revision + 1, workflow: { name: "Recovered", inputSchema: { type: "object", properties: { title: { type: "string", title: "标题" }, text: { type: "string", title: "原文" } }, required: ["title", "text"] } } };
    mocks.getDraft.mockResolvedValue(stored);
    return stored;
  });
  mocks.launch.mockImplementation(async () => {
    expect(stored?.pending).toBe(true);
    throw new Error("Response lost");
  });
  const first = render(<Page path={`/tasks/new?presetId=${mocks.preset.id}`} />);
  await prepare();
  fireEvent.click(screen.getByRole("button", { name: "开始任务" }));
  await waitFor(() => expect(mocks.launch).toHaveBeenCalledTimes(1));
  const original = mocks.launch.mock.calls[0][0];
  expect(original.executionOptions).toEqual(executionOptions);
  expect(stored?.executionOptions).toEqual(executionOptions);
  await waitFor(() => expect(screen.getByLabelText("Current route").textContent).toBe(`/tasks/new?draftId=${stored!.id}`));
  const refreshPath = screen.getByLabelText("Current route").textContent!;
  first.unmount();
  mocks.getDraft.mockResolvedValue(stored);
  render(<Page path={refreshPath} />);
  const retry = await screen.findByRole("button", { name: "使用同一请求重试" });
  expect(screen.getByLabelText("标题")).toBeDisabled();
  expect(screen.getByRole("button", { name: "删除草稿" })).toBeDisabled();
  fireEvent.click(retry);
  await waitFor(() => expect(mocks.launch).toHaveBeenCalledTimes(2));
  expect(mocks.launch.mock.calls[1][0]).toEqual(original);
});

it("does not send a launch if the pending draft cannot be persisted", async () => {
  mocks.saveDraft.mockRejectedValue(new Error("Draft response lost"));
  render(<Page />);
  await prepare();
  fireEvent.click(screen.getByRole("button", { name: "开始任务" }));
  await waitFor(() => expect(mocks.saveDraft).toHaveBeenCalledTimes(1));
  expect(mocks.launch).not.toHaveBeenCalled();
  expect(screen.getByLabelText("标题")).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "使用同一请求重试" }));
  await waitFor(() => expect(mocks.saveDraft).toHaveBeenCalledTimes(2));
  expect(mocks.saveDraft.mock.calls[0][0]).toEqual(mocks.saveDraft.mock.calls[1][0]);
});

it.each([
  ["a new task", false, new ApiRequestError({ status: 422, code: "credential_input", message: "Use a connection for credentials", details: [] })],
  ["a draft changed in another window", true, new ApiRequestError({ status: 409, code: "draft_conflict", message: "Draft changed", details: [] })],
])("keeps the unsaved input of %s when its start is refused before a run is requested", async (_task, stored, refusal) => {
  const id = `refused-${mocks.hash}`;
  if (stored) mocks.getDraft.mockResolvedValue({
    id, revision: 1, name: "共享草稿", packageKey: "task-form-fixture", workflowKey: "capture", packageHash: `test-${mocks.hash}`,
    sourceRunId: null, hasParameters: true, parameters: { title: "其他窗口的标题", text: "其他窗口的原文" }, jsonText: null,
    launchId: "other-window-launch", pending: false, bindingToken: null, needsRevalidation: false,
    workflow: { name: "保存原文", inputSchema: { type: "object", properties: { title: { type: "string", title: "标题" }, text: { type: "string", title: "原文" } }, required: ["title", "text"] } },
  });
  mocks.saveDraft.mockRejectedValue(refusal);
  const path = stored ? `/tasks/new?draftId=${id}` : undefined;
  const first = render(<Page path={path} />);
  await screen.findByLabelText("标题");
  await prepare();
  fireEvent.click(screen.getByRole("button", { name: "开始任务" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "核对连接与本次设置" })).toBeEnabled());
  expect(screen.getByLabelText("标题")).toBeEnabled();
  expect(mocks.launch).not.toHaveBeenCalled();
  first.unmount();
  render(<Page path={path} />);
  expect(await screen.findByLabelText("标题")).toHaveValue("不变的标题");
  expect(screen.getByLabelText("原文")).toHaveValue("原始内容");
  expect(screen.getByLabelText("标题")).toBeEnabled();
  const refresh = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(refresh);
  expect(refresh.defaultPrevented).toBe(true);
});

it("restores an unfinished draft with its frozen schema and saves invalid text without launching", async () => {
  mocks.getDraft.mockResolvedValue({
    id: `unfinished-${mocks.hash}`, revision: 3, name: "继续填写", packageKey: "task-form-fixture", workflowKey: "capture", packageHash: "old-revision",
    hasParameters: true, parameters: { renamed: null }, jsonText: '{"renamed": [', launchId: "not-submitted", pending: false,
    needsRevalidation: true, workflow: { name: "Old definition", inputSchema: { type: "object", properties: { renamed: { type: ["string", "null"] } } } },
  });
  render(<Page path={`/tasks/new?draftId=unfinished-${mocks.hash}`} />);
  expect(await screen.findByText("发现未完成的输入修改")).toBeVisible();
  expect(screen.getByRole("button", { name: "下载未完成输入原稿" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "开始任务" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  await waitFor(() => expect(mocks.saveDraft).toHaveBeenCalledTimes(1));
  expect(mocks.saveDraft.mock.calls[0][0]).toMatchObject({ parameters: { renamed: null }, jsonText: '{"renamed": [', packageHash: "old-revision", revision: 3 });
  expect(mocks.launch).not.toHaveBeenCalled();
});

it("locks submission throughout pending persistence and keeps the lock across the recovery URL change", async () => {
  let finishSave!: () => void;
  let failLaunch!: (error: Error) => void;
  const normalSave = mocks.saveDraft.getMockImplementation()!;
  mocks.saveDraft.mockImplementation(async (input) => {
    await new Promise<void>(resolve => { finishSave = resolve; });
    return normalSave(input);
  });
  mocks.launch.mockImplementation(() => new Promise((_resolve, reject) => { failLaunch = reject; }));
  render(<Page />);
  await prepare();
  fireEvent.click(screen.getByRole("button", { name: "开始任务" }));
  const saving = await screen.findByRole("button", { name: "正在保存启动请求…" });
  expect(saving).toBeDisabled();
  expect(screen.getByRole("button", { name: "保存草稿" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: "使用同一请求重试" })).not.toBeInTheDocument();
  fireEvent.click(saving);
  expect(mocks.saveDraft).toHaveBeenCalledTimes(1);
  expect(mocks.launch).not.toHaveBeenCalled();
  finishSave();
  await waitFor(() => expect(mocks.launch).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.getByLabelText("Current route").textContent).toContain("?draftId="));
  expect(screen.getByRole("button", { name: "正在提交…" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: "使用同一请求重试" })).not.toBeInTheDocument();
  failLaunch(new Error("Response lost"));
  await waitFor(() => expect(screen.getByRole("button", { name: "使用同一请求重试" })).toBeEnabled());
});

it("keeps a resumed unsaved draft locked while the launch response is still pending", async () => {
  const first = render(<Page />);
  await prepare();
  first.unmount();
  let complete!: (value: { id: string }) => void;
  mocks.launch.mockImplementation(() => new Promise(resolve => { complete = resolve; }));
  render(<Page />);
  await waitFor(() => expect(screen.getByRole("button", { name: "开始任务" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "开始任务" }));
  await waitFor(() => expect(mocks.launch).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.getByLabelText("Current route").textContent).toContain("?draftId="));
  expect(screen.getByRole("button", { name: "正在提交…" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: "使用同一请求重试" })).not.toBeInTheDocument();
  complete({ id: "resumed-result" });
  await waitFor(() => expect(screen.getByLabelText("Current route").textContent).toBe("/runs/resumed-result"));
});

it.each([
  ["saved", undefined, undefined],
  ["saved and started", "开始任务", "/runs/saved-draft-run"],
  ["saved and deleted", "删除草稿", "/tasks"],
])("opens a separate clean task after a draft is %s", async (_state, action, route) => {
  mocks.launch.mockResolvedValue({ id: "saved-draft-run" });
  const first = render(<Page />);
  await prepare();
  fireEvent.change(screen.getByLabelText("草稿名称"), { target: { value: "周五继续填写" } });
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  await waitFor(() => expect(screen.getByLabelText("Current route").textContent).toContain("?draftId="));
  const saved = mocks.saveDraft.mock.calls[0][0];
  if (action) {
    await waitFor(() => expect(screen.getByRole("button", { name: action })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: action }));
    await waitFor(() => expect(screen.getByLabelText("Current route").textContent).toBe(route));
  }
  first.unmount();
  render(<Page />);
  expect(screen.getByLabelText("标题")).toHaveValue("");
  expect(screen.getByLabelText("草稿名称")).toHaveValue("");
  expect(screen.queryByRole("button", { name: "删除草稿" })).not.toBeInTheDocument();
  await prepare();
  fireEvent.click(screen.getByRole("button", { name: "开始任务" }));
  await waitFor(() => expect(mocks.launch).toHaveBeenCalledTimes(action === "开始任务" ? 2 : 1));
  const restarted = mocks.saveDraft.mock.calls.at(-1)![0];
  expect(restarted).toMatchObject({ revision: 0, pending: true });
  expect(restarted.id).not.toBe(saved.id);
  expect(mocks.launch.mock.calls.at(-1)![0].launchId).not.toBe(saved.launchId);
});

it.each([
  ["rejected", new ApiRequestError({ status: 409, code: "binding_changed", message: "Connections changed", details: [] }), "开始任务"],
  ["unconfirmed", new TypeError("Network response lost"), "使用同一请求重试"],
])("opens a separate clean task after a start that was %s succeeds on the next attempt", async (_state, failure, next) => {
  mocks.launch.mockRejectedValueOnce(failure).mockResolvedValueOnce({ id: "second-attempt-run" });
  const first = render(<Page />);
  await prepare();
  fireEvent.click(screen.getByRole("button", { name: "开始任务" }));
  await waitFor(() => expect(mocks.launch).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.getByRole("button", { name: next })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: next }));
  await waitFor(() => expect(screen.getByLabelText("Current route").textContent).toBe("/runs/second-attempt-run"));
  first.unmount();
  render(<Page />);
  expect(screen.getByLabelText("标题")).toBeEnabled();
  expect(screen.getByLabelText("标题")).toHaveValue("");
  expect(screen.queryByRole("button", { name: "使用同一请求重试" })).not.toBeInTheDocument();
  const refresh = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(refresh);
  expect(refresh.defaultPrevented).toBe(false);
});

it("keeps a rejected start's input with its draft and opens the next new task clean", async () => {
  mocks.launch.mockRejectedValue(new ApiRequestError({ status: 409, code: "binding_changed", message: "Connections changed", details: [] }));
  const first = render(<Page />);
  await prepare();
  fireEvent.click(screen.getByRole("button", { name: "开始任务" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "核对连接与本次设置" })).toBeEnabled());
  fireEvent.change(screen.getByLabelText("标题"), { target: { value: "核对后修改的标题" } });
  const draftPath = screen.getByLabelText("Current route").textContent!;
  expect(draftPath).toContain("?draftId=");
  first.unmount();
  const fresh = render(<Page />);
  expect(screen.getByLabelText("标题")).toHaveValue("");
  expect(screen.queryByRole("button", { name: "删除草稿" })).not.toBeInTheDocument();
  fresh.unmount();
  render(<Page path={draftPath} />);
  expect(await screen.findByLabelText("标题")).toHaveValue("核对后修改的标题");
});

it("saves a conflicting draft as a separate task and reopens the other window's draft unchanged", async () => {
  const id = `shared-${mocks.hash}`;
  const shared = {
    id, revision: 1, name: "共享草稿", packageKey: "task-form-fixture", workflowKey: "capture", packageHash: `test-${mocks.hash}`,
    sourceRunId: null, hasParameters: true, parameters: { title: "其他窗口的标题", text: "其他窗口的原文" }, jsonText: null,
    launchId: "shared-launch", pending: false, bindingToken: null, needsRevalidation: false,
    workflow: { name: "保存原文", inputSchema: { type: "object", properties: { title: { type: "string", title: "标题" }, text: { type: "string", title: "原文" } }, required: ["title", "text"] } },
  };
  const server = new Map<string, unknown>([[id, shared]]);
  mocks.getDraft.mockImplementation(async (draftId: string) => server.get(draftId));
  mocks.saveDraft.mockImplementation(async (input) => {
    if (input.id === id) throw new ApiRequestError({ status: 409, code: "draft_conflict", message: "Draft changed", details: [] });
    const saved = { ...shared, ...input, revision: input.revision + 1 };
    server.set(input.id, saved);
    return saved;
  });
  mocks.launch.mockReturnValue(new Promise(() => undefined));
  const first = render(<Page path={`/tasks/new?draftId=${id}`} />);
  fireEvent.change(await screen.findByLabelText("标题"), { target: { value: "本窗口的标题" } });
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  fireEvent.click(await screen.findByRole("button", { name: "另存为新草稿" }));
  await waitFor(() => expect(mocks.saveDraft).toHaveBeenCalledTimes(2));
  const copy = mocks.saveDraft.mock.calls[1][0];
  expect(copy).toMatchObject({ revision: 0, parameters: { title: "本窗口的标题", text: "其他窗口的原文" } });
  expect(copy.id).not.toBe(id);
  expect(copy.launchId).not.toBe("shared-launch");
  await waitFor(() => expect(screen.getByLabelText("Current route").textContent).toBe(`/tasks/new?draftId=${copy.id}`));
  await waitFor(() => expect(screen.getByRole("button", { name: "开始任务" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "开始任务" }));
  await waitFor(() => expect(mocks.launch).toHaveBeenCalledTimes(1));
  expect(mocks.launch.mock.calls[0][0].launchId).toBe(copy.launchId);
  first.unmount();
  render(<Page path={`/tasks/new?draftId=${id}`} />);
  expect(await screen.findByLabelText("标题")).toHaveValue("其他窗口的标题");
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  await waitFor(() => expect(mocks.saveDraft.mock.calls.at(-1)![0]).toMatchObject({ id, revision: 1, launchId: "shared-launch" }));
});

it.each(["object", "array", "string", "integer", "number", "boolean", "null"])(
  "keeps a %s input task discoverable from its catalog action",
  (type) => {
    mocks.schema = type === "object"
      ? { type, properties: {} }
      : type === "array" ? { type, items: { type: "string" } } : { type };
    render(<Page path="/tasks" />);
    expect(screen.getByRole("heading", { name: "保存原文" })).toBeVisible();
    expect(screen.getByRole("link", { name: "选择任务" })).toHaveAttribute(
      "href", "/tasks/new?packageKey=task-form-fixture&workflowKey=capture",
    );
  },
);
it.each([
  [{ hasParameters: false, parameters: null, validationStatus: "not_applicable" }, "仅收藏任务，不含输入", true],
  [{ hasParameters: true, parameters: null, validationStatus: "valid" }, "已保存输入", true],
  [{ hasParameters: true, parameters: { title: "x" }, validationStatus: "unavailable" }, "对应的任务已不可用，可以删除此配置。", false],
] as const)("tells what a saved entry holds before it is opened (%j)", (entry, label, opens) => {
  mocks.preset = {
    id: `entry-${mocks.hash}`, name: "早间配置", packageKey: "task-form-fixture", workflowKey: "capture",
    packageHash: `test-${mocks.hash}`, isFavorite: true, isPinned: false, currentPackageHash: `test-${mocks.hash}`,
    needsRevalidation: false, validationErrors: [], ...entry,
  };
  render(<Page path="/tasks" />);
  expect(screen.getByText(label)).toBeVisible();
  expect(screen.queryByRole("link", { name: "早间配置" }) !== null).toBe(opens);
  expect(screen.getByRole("button", { name: "删除配置" })).toBeEnabled();
});
it.each([
  [{ hasParameters: false, parameters: null, validationStatus: "not_applicable" }, false],
  [{ hasParameters: true, parameters: { title: "x", text: "y" }, validationStatus: "valid" }, true],
] as const)("asks to re-check inputs after a task update only for entries with saved inputs (%j)", (entry, recheck) => {
  mocks.preset = {
    id: `updated-${mocks.hash}`, name: "早间配置", packageKey: "task-form-fixture", workflowKey: "capture",
    packageHash: "earlier-revision", isFavorite: true, isPinned: false, currentPackageHash: `test-${mocks.hash}`,
    needsRevalidation: true, validationErrors: [], ...entry,
  };
  render(<Page path="/tasks" />);
  expect(screen.getByRole("link", { name: "早间配置" })).toBeVisible();
  expect(screen.queryByText("定义已更新，使用前重新核对输入。") !== null).toBe(recheck);
});
it.each([
  [{ hasParameters: false, parameters: null, validationStatus: "not_applicable" }, false],
  [{ hasParameters: true, parameters: { title: "x", text: "y" }, validationStatus: "valid" }, true],
] as const)("says inputs were kept from an earlier task version only when the entry saved inputs (%j)", (entry, kept) => {
  mocks.preset = {
    id: `opened-${mocks.hash}`, name: "早间配置", packageKey: "task-form-fixture", workflowKey: "capture",
    packageHash: "earlier-revision", isFavorite: true, isPinned: false, currentPackageHash: `test-${mocks.hash}`,
    needsRevalidation: true, validationErrors: [], ...entry,
  };
  render(<Page path={`/tasks/new?presetId=${mocks.preset.id}`} />);
  expect(screen.getByText("保存常用输入或收藏任务（可选）")).toBeVisible();
  expect(screen.queryByText("该配置来自较早的任务版本。所有输入已保留，请检查本次信息后再开始。") !== null).toBe(kept);
});
