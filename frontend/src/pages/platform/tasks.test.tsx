import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, Link, MemoryRouter, RouterProvider, useLocation } from "react-router";
import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TaskPage, TasksPage } from "./tasks";
import { forgetDraft, taskDrafts } from "./task-draft-session";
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
  workflowName: "保存原文",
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
                name: mocks.workflowName,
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
  mocks.workflowName = "保存原文";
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
afterEach(() => {
  for (const { serverId } of taskDrafts.values()) forgetDraft(serverId);
  vi.unstubAllGlobals();
});
const canUnload = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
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
it("rechecks a changed nested __proto__ field and launches with its own review", async () => {
  mocks.schema = {
    type: "object", required: ["entry"],
    properties: {
      entry: {
        type: "object", required: ["__proto__"],
        properties: { ["__proto__"]: { type: "string", title: "业务内容", minLength: 1 } },
      },
    },
  };
  const ready = await mocks.prepare();
  mocks.prepare.mockReset().mockImplementation(async ({ parameters }) => ({
    ...ready, bindingToken: `review:${parameters.entry["__proto__"]}`,
  }));
  mocks.launch.mockResolvedValue({ id: "reviewed-run" });
  render(<Page />);
  const field = screen.getByLabelText("业务内容");
  fireEvent.change(field, { target: { value: "first" } });
  await screen.findByRole("region", { name: "本次有效设置" });
  fireEvent.change(field, { target: { value: "second" } });
  await waitFor(() => expect(mocks.prepare).toHaveBeenCalledTimes(2));
  const start = screen.getByRole("button", { name: "开始任务" });
  await waitFor(() => expect(start).toBeEnabled());
  fireEvent.click(start);
  await waitFor(() => expect(mocks.launch).toHaveBeenCalledOnce());
  const command = mocks.launch.mock.calls[0][0];
  expect(command.bindingToken).toBe("review:second");
  expect(JSON.stringify(command.parameters)).toBe('{"entry":{"__proto__":"second"}}');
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
it("keeps a legal long workflow name launchable without truncating its business input", async () => {
  mocks.workflowName = "字".repeat(159) + "𠮷" + "长".repeat(40);
  mocks.launch.mockResolvedValue({ id: "long-name-run" });
  render(<Page />);
  fireEvent.change(screen.getByLabelText("标题"), { target: { value: mocks.workflowName } });
  fireEvent.change(screen.getByLabelText("原文"), { target: { value: "完整输入" } });
  fireEvent.click(screen.getByText("保存常用输入或收藏任务（可选）"));
  fireEvent.click(screen.getByRole("button", { name: "保存为新配置" }));
  await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
  const generated = "字".repeat(159) + "𠮷";
  expect(mocks.save.mock.calls[0][0].name).toBe(generated);
  const start = screen.getByRole("button", { name: "开始任务" });
  await waitFor(() => expect(start).toBeEnabled());
  fireEvent.click(start);
  await waitFor(() => expect(mocks.launch).toHaveBeenCalledOnce());
  expect(mocks.saveDraft.mock.calls[0][0].name).toBe(generated);
  expect(mocks.launch.mock.calls[0][0].parameters.title).toBe(mocks.workflowName);
});

it("trims a generated draft name after clipping to the server's limit", async () => {
  const prefix = "A".repeat(159);
  mocks.workflowName = prefix + " remainder";
  render(<Page />);
  await prepare();
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  await waitFor(() => expect(mocks.saveDraft).toHaveBeenCalledOnce());
  expect(mocks.saveDraft.mock.calls[0][0].name).toBe(prefix);
});

it("keeps an overlong custom name editable instead of sending a rejected draft or preset", async () => {
  render(<Page />);
  await prepare();
  const field = screen.getByLabelText("草稿名称");
  const name = "𠮷".repeat(161);
  fireEvent.change(field, { target: { value: name } });
  fireEvent.click(screen.getByText("保存常用输入或收藏任务（可选）"));
  expect(screen.getByText(/名称最多 160 个字符/)).toBeVisible();
  expect(field).toHaveValue(name);
  for (const action of ["保存草稿", "保存为新配置", "仅收藏任务，不保存输入", "开始任务"]) {
    expect(screen.getByRole("button", { name: action })).toBeDisabled();
  }
  fireEvent.change(field, { target: { value: "𠮷".repeat(160) } });
  expect(screen.getByRole("button", { name: "保存草稿" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "开始任务" })).toBeEnabled();
});

it.each(["new", "preset", "run"])("keeps a local %s input separate from a pending draft with the same id", async (source) => {
  const id = source === "new" ? "new" : "41f8ca6c-cc77-463e-a41b-579344b62074";
  const task = { packageKey: "task-form-fixture", workflowKey: "capture", packageHash: `test-${mocks.hash}` };
  const inputSchema = { type: "string", title: "内容" };
  mocks.schema = inputSchema;
  const workflow = { name: "Task", inputSchema, outputSchema: {}, nodes: {}, outputMapping: {} };
  let path;
  if (source === "preset") {
    path = `/tasks/new?presetId=${id}`;
    mocks.preset = {
      ...task, id, name: "常用输入", hasParameters: true, parameters: "常用内容", isFavorite: false, isPinned: false,
      currentPackageHash: task.packageHash, needsRevalidation: false, validationStatus: "valid", validationErrors: [],
    };
  } else if (source === "run") {
    path = `/tasks/new?fromRun=${id}`;
    mocks.historical = { ...task, sourceRunId: id, workflow, inputSchema, parameters: "历史内容" };
  }
  const first = render(<Page path={path} />);
  fireEvent.change(screen.getByLabelText("内容"), { target: { value: "尚未保存的填写" } });
  first.unmount();
  const historical = mocks.historical;
  mocks.historical = undefined;
  mocks.getDraft.mockResolvedValue({
    ...task, id, revision: 1, name: "待核实草稿", workflow, parameters: "服务器输入", hasParameters: true,
    pending: true, bindingToken: "reviewed", launchId: "pending-launch",
  });
  mocks.launch.mockResolvedValue({ id: "recovered" });
  const stored = render(<Page path={`/tasks/new?draftId=${id}`} />);
  const field = await screen.findByLabelText("内容");
  expect(field).toHaveValue("服务器输入");
  expect(field).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "使用同一请求重试" }));
  await waitFor(() => expect(screen.getByLabelText("Current route")).toHaveTextContent("/runs/recovered"));
  expect(mocks.launch.mock.calls[0][0]).toMatchObject({
    parameters: "服务器输入", launchId: "pending-launch", bindingToken: "reviewed",
  });
  stored.unmount();
  mocks.historical = historical;
  render(<Page path={path} />);
  expect(screen.getByLabelText("内容")).toHaveValue("尚未保存的填写");
});

it("preserves the exact stored draft name when retrying and releasing a pending launch", async () => {
  const id = `pending-name-${mocks.hash}`;
  const name = "A".repeat(159) + " ";
  mocks.getDraft.mockResolvedValue({
    id, revision: 1, name, packageKey: "task-form-fixture", workflowKey: "capture",
    packageHash: `test-${mocks.hash}`, parameters: {}, hasParameters: true,
    pending: true, bindingToken: "reviewed", launchId: "pending-launch",
    workflow: { name: "Task", inputSchema: { type: "object" } },
  });
  mocks.saveDraft.mockImplementation(async (draft) => ({
    ...draft, revision: draft.revision + 1,
    workflow: { name: "Task", inputSchema: { type: "object" } },
  }));
  mocks.launch.mockRejectedValue(new ApiRequestError({
    status: 409, code: "binding_changed", message: "Please review", details: [],
  }));
  render(<Page path={`/tasks/new?draftId=${id}`} />);
  fireEvent.click(await screen.findByRole("button", { name: "使用同一请求重试" }));
  await waitFor(() => expect(mocks.saveDraft).toHaveBeenCalledTimes(2));
  expect(mocks.saveDraft.mock.calls.map(([payload]) => [payload.name, payload.pending])).toEqual([
    [name, true], [name, false],
  ]);
});

it.each(["draft", "launch"])("keeps the name submitted before a lost %s response when the preset is renamed", async (phase) => {
  const packageHash = `test-${mocks.hash}`;
  mocks.preset = {
    id: `renamed-${mocks.hash}`, name: "原配置名称", packageKey: "task-form-fixture", workflowKey: "capture",
    packageHash, hasParameters: true, parameters: { title: "原标题", text: "原文" },
    isFavorite: false, isPinned: false, currentPackageHash: packageHash,
    needsRevalidation: false, validationStatus: "valid", validationErrors: [],
  };
  const path = `/tasks/new?presetId=${mocks.preset.id}`;
  if (phase === "draft") mocks.saveDraft.mockRejectedValueOnce(new TypeError("lost"));
  else mocks.launch.mockRejectedValueOnce(new TypeError("lost"));
  mocks.launch.mockResolvedValue({ id: "confirmed" });
  const first = render(<Page path={path} />);
  await screen.findByRole("region", { name: "本次有效设置" });
  fireEvent.click(screen.getByRole("button", { name: "开始任务" }));
  await screen.findByRole("button", { name: "使用同一请求重试" });
  const original = mocks.saveDraft.mock.calls[0][0];
  expect(original.name).toBe("原配置名称");
  first.unmount();
  mocks.preset = { ...mocks.preset, name: "另一窗口的新名称", parameters: { title: "新标题", text: "新原文" } };
  render(<Page path={path} />);
  expect(screen.getByLabelText("标题")).toHaveValue("原标题");
  expect(screen.getByLabelText("草稿名称")).toHaveValue("原配置名称");
  fireEvent.click(screen.getByRole("button", { name: "使用同一请求重试" }));
  await waitFor(() => expect(screen.getByLabelText("Current route")).toHaveTextContent("/runs/confirmed"));
  expect(mocks.saveDraft.mock.calls[1][0]).toEqual({ ...original, revision: phase === "draft" ? 0 : 1 });
  expect(mocks.launch.mock.calls.at(-1)![0]).toMatchObject({
    launchId: original.launchId, bindingToken: original.bindingToken, parameters: original.parameters,
  });
  expect(mocks.launch).toHaveBeenCalledTimes(phase === "draft" ? 1 : 2);
});

it.each(["draft_conflict", "draft_pending"])("does not mistake %s on a retry PUT for a rejected launch", async (code) => {
  mocks.launch.mockRejectedValueOnce(new TypeError("lost")).mockResolvedValueOnce({ id: "confirmed" });
  render(<Page />);
  await prepare();
  fireEvent.click(screen.getByRole("button", { name: "开始任务" }));
  const retry = await screen.findByRole("button", { name: "使用同一请求重试" });
  mocks.saveDraft.mockRejectedValueOnce(new ApiRequestError({ status: 409, code, message: "Conflict" }));
  fireEvent.click(retry);
  await screen.findByText(code === "draft_pending" ? "任务是否开始仍需确认" : "草稿已在其他窗口更新");
  expect(mocks.launch).toHaveBeenCalledOnce();
  expect(screen.getByLabelText("标题")).toBeDisabled();
  expect(screen.getByRole("button", { name: "删除草稿" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "使用同一请求重试" }));
  await waitFor(() => expect(screen.getByLabelText("Current route")).toHaveTextContent("/runs/confirmed"));
  expect(mocks.saveDraft.mock.calls[2][0]).toEqual(mocks.saveDraft.mock.calls[1][0]);
  expect(mocks.launch.mock.calls[1][0]).toEqual(mocks.launch.mock.calls[0][0]);
});

it.each(["accepted", "rejected"])("lets the server resolve an older pending decimal input (%s)", async (outcome) => {
  const id = `pending-step-${mocks.hash}`;
  const parameters = 0.35000000000000003;
  mocks.schema = { type: "number", title: "数量", multipleOf: 0.01 };
  mocks.getDraft.mockResolvedValue({
    id, revision: 1, name: "之前的请求", packageKey: "task-form-fixture", workflowKey: "capture",
    packageHash: "original-revision", parameters, hasParameters: true,
    pending: true, bindingToken: "original-review", launchId: "original-launch",
    workflow: { name: "Task", inputSchema: mocks.schema },
  });
  if (outcome === "accepted") mocks.launch.mockResolvedValue({ id: "original-run" });
  else mocks.launch.mockRejectedValue(new ApiRequestError({
    status: 422, code: "invalid_value", message: "Invalid input", details: [],
  }));
  render(<Page path={`/tasks/new?draftId=${id}`} />);
  const retry = await screen.findByRole("button", { name: "使用同一请求重试" });
  expect(screen.getByLabelText("数量")).toBeDisabled();
  expect(retry).toBeEnabled();
  fireEvent.click(retry);
  await waitFor(() => expect(mocks.launch).toHaveBeenCalledOnce());
  expect(mocks.launch.mock.calls[0][0]).toMatchObject({
    parameters, revisionHash: "original-revision", bindingToken: "original-review", launchId: "original-launch",
  });
  if (outcome === "accepted") {
    await waitFor(() => expect(screen.getByLabelText("Current route")).toHaveTextContent("/runs/original-run"));
  } else {
    await waitFor(() => expect(screen.getByLabelText("数量")).toBeEnabled());
    expect(mocks.saveDraft.mock.calls.at(-1)![0]).toMatchObject({ id, pending: false, parameters });
    expect(screen.getByRole("button", { name: "开始任务" })).toBeDisabled();
  }
  expect(mocks.prepare).not.toHaveBeenCalled();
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
it("protects drafts after leaving their editors until the last unsaved input is saved or deleted", async () => {
  const id = `separate-${mocks.hash}`;
  const path = `/tasks/new?draftId=${id}`;
  mocks.getDraft.mockResolvedValue({
    id, revision: 1, name: "独立草稿", packageKey: "task-form-fixture", workflowKey: "capture",
    packageHash: `test-${mocks.hash}`, parameters: {}, hasParameters: true,
    pending: false, launchId: "draft-launch", workflow: { name: "Task", inputSchema: { type: "object" } },
  });
  const stored = render(<Page path={path} />);
  fireEvent.change(await screen.findByLabelText("草稿名称"), { target: { value: "暂存名称" } });
  stored.unmount();
  expect(canUnload()).toBe(false);
  const other = render(<Page />);
  fireEvent.change(screen.getByLabelText("标题"), { target: { value: "另一份草稿" } });
  other.unmount();
  const reopened = render(<Page path={path} />);
  expect(await screen.findByLabelText("草稿名称")).toHaveValue("暂存名称");
  fireEvent.click(screen.getByRole("button", { name: "删除草稿" }));
  await waitFor(() => expect(screen.getByLabelText("Current route").textContent).toBe("/tasks"));
  reopened.unmount();
  expect(canUnload()).toBe(false);
  const remaining = render(<Page />);
  expect(screen.getByLabelText("标题")).toHaveValue("另一份草稿");
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  await screen.findByText(/草稿已保存，可以关闭页面/);
  remaining.unmount();
  expect(canUnload()).toBe(true);
});
async function leaveWhileSavingDraft(refused = false) {
  const id = `delayed-${mocks.hash}`;
  const path = `/tasks/new?draftId=${id}`;
  mocks.schema = { type: "string", title: "内容" };
  mocks.getDraft.mockResolvedValue({
    id, revision: 1, name: "独立草稿", packageKey: "task-form-fixture", workflowKey: "capture",
    packageHash: `test-${mocks.hash}`, parameters: "已保存", hasParameters: true,
    pending: false, launchId: "draft-launch", workflow: { name: "Task", inputSchema: mocks.schema },
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const save = mocks.saveDraft.getMockImplementation()!;
  mocks.saveDraft.mockImplementation(async (input) => {
    await gate;
    if (refused) throw new ApiRequestError({ status: 409, code: "draft_conflict", message: "Draft changed", details: [] });
    return save(input);
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 15_000 } } });
  const router = createMemoryRouter([
    { path: "/tasks/new", element: <TaskPage /> },
    { path: "/tasks", element: <TasksPage /> },
  ], { initialEntries: [path] });
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  fireEvent.change(await screen.findByLabelText("内容"), { target: { value: "保存的内容" } });
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  await waitFor(() => expect(mocks.saveDraft).toHaveBeenCalledOnce());
  await act(() => router.navigate("/tasks"));
  const settle = async () => {
    release();
    await waitFor(() => expect(client.isMutating()).toBe(0));
  };
  return { router, id, path, settle };
}

it("keeps the user on the task list when the previous editor's save completes", async () => {
  const { router, settle } = await leaveWhileSavingDraft();
  expect(canUnload()).toBe(false);
  await settle();
  expect(router.state.location.pathname).toBe("/tasks");
  expect(canUnload()).toBe(true);
  expect(mocks.launch).not.toHaveBeenCalled();
});

it.each([false, true])("preserves edits made in a reopened draft when an older save settles (refused: %s)", async (refused) => {
  const { router, id, path, settle } = await leaveWhileSavingDraft(refused);
  await act(() => router.navigate(path));
  const input = await screen.findByLabelText("内容");
  expect(input).toHaveValue("保存的内容");
  fireEvent.change(input, { target: { value: "新窗口的编辑" } });
  await settle();
  expect(canUnload()).toBe(false);
  await act(() => router.navigate("/tasks"));
  await act(() => router.navigate(path));
  expect(await screen.findByLabelText("内容")).toHaveValue("新窗口的编辑");
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  if (refused) {
    await screen.findByRole("button", { name: "另存为新草稿" });
    expect(screen.getByLabelText("内容")).toHaveValue("新窗口的编辑");
  } else await screen.findByText(/草稿已保存，可以关闭页面/);
  expect(mocks.saveDraft.mock.calls[1][0]).toMatchObject({
    id, revision: refused ? 1 : 2, launchId: "draft-launch", parameters: "新窗口的编辑",
  });
  expect(canUnload()).toBe(!refused);
  expect(mocks.launch).not.toHaveBeenCalled();
});

it("advances the same editor's revision without marking its newer text saved", async () => {
  const { router, id, path, settle } = await leaveWhileSavingDraft();
  await act(() => router.navigate(path));
  fireEvent.change(await screen.findByLabelText("内容"), { target: { value: "继续编辑" } });
  await settle();
  expect(screen.getByText(/有尚未保存的修改/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  await screen.findByText(/草稿已保存，可以关闭页面/);
  expect(mocks.saveDraft.mock.calls[1][0]).toMatchObject({ id, revision: 2, parameters: "继续编辑" });
  expect(canUnload()).toBe(true);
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

it.each([
  ["stored", "current"],
  ["stored", "task"],
  ["not stored", "recovery"],
  ["conflict", "recovery"],
])("retries only the release after a refused launch (%s, %s)", async (outcome, entry) => {
  const conflict = new ApiRequestError({ status: 409, code: "draft_conflict", message: "Draft changed", details: [] });
  mocks.launch.mockRejectedValue(new ApiRequestError({ status: 409, code: "binding_changed", message: "Connections changed", details: [] }));
  const save = mocks.saveDraft.getMockImplementation()!;
  mocks.saveDraft.mockImplementationOnce(save).mockImplementationOnce(async (input) => {
    if (outcome === "stored") {
      const released = await save(input);
      // The server acknowledges an identical repeat before checking its old revision.
      mocks.saveDraft.mockImplementationOnce(async (repeat) => {
        if (repeat.pending) throw conflict;
        return released;
      });
    } else if (outcome === "conflict") {
      mocks.saveDraft.mockRejectedValue(conflict);
      throw conflict;
    }
    throw new TypeError("Release response lost");
  });
  const first = render(<Page />);
  await prepare();
  fireEvent.click(screen.getByRole("button", { name: "开始任务" }));
  await screen.findByRole("button", { name: "使用同一请求重试" });
  const release = mocks.saveDraft.mock.calls[1][0];
  expect(release).toEqual({ ...mocks.saveDraft.mock.calls[0][0], revision: 1, pending: false, bindingToken: null });
  if (entry !== "current") {
    first.unmount();
    render(<Page path={entry === "recovery" ? `/tasks/new?draftId=${release.id}` : undefined} />);
  }
  const retry = await screen.findByRole("button", { name: "使用同一请求重试" });
  expect(screen.getByText(/启动请求已被拒绝.*不会再次启动任务/)).toBeVisible();
  expect(screen.getByLabelText("标题")).toBeDisabled();
  fireEvent.click(retry);
  await waitFor(() => expect(mocks.saveDraft).toHaveBeenCalledTimes(3));
  expect(mocks.saveDraft.mock.calls[2][0]).toEqual(release);
  if (outcome === "conflict") {
    await screen.findByText("草稿已在其他窗口更新");
    expect(screen.getByLabelText("标题")).toBeDisabled();
    expect(screen.getByRole("button", { name: "删除草稿" })).toBeDisabled();
  } else {
    await screen.findByText("本次设置已变化");
    expect(screen.getByLabelText("标题")).toBeEnabled();
    fireEvent.change(screen.getByLabelText("标题"), { target: { value: "重新核对" } });
    fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
    await screen.findByText(/草稿已保存，可以关闭页面/);
    expect(mocks.saveDraft.mock.calls[3][0]).toMatchObject({
      id: release.id, pending: false, revision: 2, parameters: { title: "重新核对" },
    });
  }
  expect(mocks.launch).toHaveBeenCalledOnce();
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
  const first = render(<Page />);
  await prepare();
  fireEvent.click(screen.getByRole("button", { name: "开始任务" }));
  await waitFor(() => expect(mocks.saveDraft).toHaveBeenCalledTimes(1));
  expect(mocks.launch).not.toHaveBeenCalled();
  expect(screen.getByLabelText("标题")).toBeDisabled();
  await screen.findByRole("button", { name: "使用同一请求重试" });
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);
  first.unmount();
  expect(canUnload()).toBe(false);
  render(<Page />);
  expect(screen.getByLabelText("标题")).toHaveValue("不变的标题");
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);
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
  expect(canUnload()).toBe(false);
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

it.each(["original", "reopened", "edited"])("only the original editor may submit after a delayed preparation (%s)", async (mode) => {
  const ready = await mocks.prepare();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  mocks.schema = { type: "string", title: "内容", minLength: 1 };
  mocks.prepare.mockReset().mockRejectedValueOnce(new Error("Preparation unavailable"))
    .mockImplementationOnce(async () => { await gate; return ready; }).mockResolvedValue(ready);
  mocks.launch.mockResolvedValue({ id: "verified" });
  const path = "/tasks/new?packageKey=task-form-fixture&workflowKey=capture";
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([
    { path: "/tasks/new", element: <TaskPage /> },
    { path: "/tasks", element: <TasksPage /> },
    { path: "/runs/:run", element: <p>新结果</p> },
  ], { initialEntries: [path] });
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  fireEvent.change(await screen.findByLabelText("内容"), { target: { value: "最初的输入" } });
  await screen.findByText("暂时未能完成操作");
  fireEvent.click(screen.getByRole("button", { name: "开始任务" }));
  await waitFor(() => expect(mocks.prepare).toHaveBeenCalledTimes(2));
  if (mode !== "original") {
    await act(() => router.navigate("/tasks"));
    await act(() => router.navigate(path));
    const field = await screen.findByLabelText("内容");
    expect(field).toBeEnabled();
    if (mode === "edited") fireEvent.change(field, { target: { value: "重新填写的内容" } });
  }
  await act(async () => { release(); await gate; });
  if (mode !== "original") {
    expect(mocks.saveDraft).not.toHaveBeenCalled();
    expect(mocks.launch).not.toHaveBeenCalled();
    expect(canUnload()).toBe(false);
    await act(() => router.navigate("/tasks"));
    await act(() => router.navigate(path));
    const start = await screen.findByRole("button", { name: "开始任务" });
    await waitFor(() => expect(start).toBeEnabled());
    fireEvent.click(start);
  }
  await screen.findByText("新结果");
  expect(mocks.saveDraft).toHaveBeenCalledOnce();
  expect(mocks.launch).toHaveBeenCalledOnce();
  expect(mocks.launch.mock.calls[0][0].parameters).toBe(mode === "edited" ? "重新填写的内容" : "最初的输入");
});

it.each(["draft", "launch"])("does not navigate from a closed task form after a late %s receipt", async (phase) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const save = mocks.saveDraft.getMockImplementation()!;
  mocks.saveDraft.mockImplementationOnce(async (input) => {
    if (phase === "draft") await gate;
    return save(input);
  });
  mocks.launch.mockImplementationOnce(async () => {
    if (phase === "launch") await gate;
    return { id: "accepted" };
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([
    { path: "/tasks/new", element: <TaskPage /> },
    { path: "/tasks", element: <TasksPage /> },
    { path: "/runs/:run", element: <p>新结果</p> },
  ], { initialEntries: ["/tasks/new?packageKey=task-form-fixture&workflowKey=capture"] });
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  await prepare();
  fireEvent.click(screen.getByRole("button", { name: "开始任务" }));
  await waitFor(() => expect(phase === "draft" ? mocks.saveDraft : mocks.launch).toHaveBeenCalledOnce());
  await act(() => router.navigate("/tasks"));
  const paths: string[] = [];
  const unsubscribe = router.subscribe(({ location }) => paths.push(location.pathname));
  release();
  await waitFor(() => expect(mocks.launch).toHaveBeenCalledOnce());
  await waitFor(() => expect(client.isMutating()).toBe(0));
  unsubscribe();
  expect(router.state.location.pathname).toBe("/tasks");
  expect(paths).not.toContain("/tasks/new");
  expect(canUnload()).toBe(true);
});

it.each(["save", "draft", "launch"])("does not interrupt a lazy page change for a late %s receipt", async (phase) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let openPage!: () => void;
  const page = new Promise<void>((resolve) => { openPage = resolve; });
  const save = mocks.saveDraft.getMockImplementation()!;
  mocks.saveDraft.mockImplementationOnce(async (input) => {
    if (phase !== "launch") await gate;
    return save(input);
  });
  mocks.launch.mockImplementationOnce(async () => {
    if (phase === "launch") await gate;
    return { id: "accepted" };
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([
    { path: "/tasks/new", element: <><Link to="/attention">执行更新</Link><TaskPage /></> },
    { path: "/attention", lazy: async () => { await page; return { Component: () => <p>执行更新列表</p> }; } },
    { path: "/runs/:run", element: <p>新结果</p> },
  ], { initialEntries: ["/tasks/new?packageKey=task-form-fixture&workflowKey=capture"] });
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  await prepare();
  fireEvent.click(screen.getByRole("button", { name: phase === "save" ? "保存草稿" : "开始任务" }));
  await waitFor(() => expect(phase === "launch" ? mocks.launch : mocks.saveDraft).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole("link", { name: "执行更新" }));
  await waitFor(() => expect(router.state.navigation.location?.pathname).toBe("/attention"));
  release();
  try {
    if (phase !== "save") await waitFor(() => expect(mocks.launch).toHaveBeenCalledOnce());
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(router.state.navigation.location?.pathname).toBe("/attention");
  } finally { openPage(); }
  await screen.findByText("执行更新列表");
  expect(router.state.location.pathname).toBe("/attention");
  expect(mocks.saveDraft).toHaveBeenCalledOnce();
  expect(mocks.launch).toHaveBeenCalledTimes(phase === "save" ? 0 : 1);
  expect(canUnload()).toBe(true);
});

it.each(["task", "recovery", "rejected", "offline"])("receives an in-flight launch in a reopened editor: %s", async (mode) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  mocks.launch.mockImplementationOnce(async () => {
    await gate;
    if (mode === "rejected") throw new ApiRequestError({ status: 409, code: "binding_changed", message: "changed", details: [] });
    if (mode === "offline") throw new TypeError("response lost");
    mocks.getDraft.mockRejectedValue(new ApiRequestError({ status: 404, code: "draft_not_found", message: "deleted", details: [] }));
    return { id: "confirmed" };
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 15_000 } } });
  const task = "/tasks/new?packageKey=task-form-fixture&workflowKey=capture";
  const router = createMemoryRouter([
    { path: "/tasks/new", element: <TaskPage /> },
    { path: "/tasks", element: <TasksPage /> },
    { path: "/runs/:run", element: <p>新结果</p> },
  ], { initialEntries: [task] });
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  await prepare();
  fireEvent.click(screen.getByRole("button", { name: "开始任务" }));
  await waitFor(() => expect(mocks.launch).toHaveBeenCalledOnce());
  const recovery = router.state.location.pathname + router.state.location.search;
  expect(recovery).toContain("?draftId=");
  await act(() => router.navigate("/tasks"));
  await act(() => router.navigate(mode === "recovery" ? recovery : task));
  expect(screen.queryByRole("button", { name: "使用同一请求重试" })).not.toBeInTheDocument();
  release();
  if (mode === "offline") {
    const retry = await screen.findByRole("button", { name: "使用同一请求重试" });
    expect(screen.getByLabelText("标题")).toBeDisabled();
    mocks.launch.mockResolvedValueOnce({ id: "confirmed" });
    fireEvent.click(retry);
    await screen.findByText("新结果");
    expect(mocks.launch.mock.calls[1][0]).toEqual(mocks.launch.mock.calls[0][0]);
    return;
  }
  if (mode === "rejected") {
    await screen.findByText("本次设置已变化");
    expect(screen.getByLabelText("标题")).toBeEnabled();
    expect(screen.getByLabelText("标题")).toHaveValue("不变的标题");
    expect(mocks.saveDraft.mock.calls.at(-1)![0]).toMatchObject({ pending: false, revision: 1 });
    expect(mocks.launch).toHaveBeenCalledOnce();
    return;
  }
  const link = await screen.findByRole("link", { name: "查看已启动的任务" });
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(router.state.location.pathname).toBe("/tasks/new");
  expect(link).toHaveAttribute("href", "/runs/confirmed");
  expect(mocks.launch).toHaveBeenCalledOnce();
  expect(mocks.saveDraft).toHaveBeenCalledOnce();
  expect(canUnload()).toBe(true);
  fireEvent.click(link);
  await screen.findByText("新结果");
});

it("stops warning on a late draft receipt after leaving, even if the launch remains uncertain", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const save = mocks.saveDraft.getMockImplementation()!;
  mocks.saveDraft.mockImplementation(async (input) => { await gate; return save(input); });
  mocks.launch.mockRejectedValue(new TypeError("Launch response lost"));
  const view = render(<Page />);
  await prepare();
  fireEvent.click(screen.getByRole("button", { name: "开始任务" }));
  await waitFor(() => expect(mocks.saveDraft).toHaveBeenCalledOnce());
  view.unmount();
  expect(canUnload()).toBe(false);
  expect(mocks.launch).not.toHaveBeenCalled();
  release();
  await waitFor(() => expect(mocks.launch).toHaveBeenCalledOnce());
  expect(canUnload()).toBe(true);
  render(<Page />);
  expect(screen.getByRole("button", { name: "使用同一请求重试" })).toBeEnabled();
  expect(screen.getByLabelText("标题")).toBeDisabled();
  expect(canUnload()).toBe(true);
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
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);
  finishSave();
  await waitFor(() => expect(mocks.launch).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.getByLabelText("Current route").textContent).toContain("?draftId="));
  expect(screen.getByRole("button", { name: "正在提交…" })).toBeDisabled();
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
  expect(screen.queryByRole("button", { name: "使用同一请求重试" })).not.toBeInTheDocument();
  failLaunch(new Error("Response lost"));
  await waitFor(() => expect(screen.getByRole("button", { name: "使用同一请求重试" })).toBeEnabled());
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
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

it("keeps the local name when copying a draft started in another window", async () => {
  const id = `pending-conflict-${mocks.hash}`;
  const path = `/tasks/new?draftId=${id}`;
  mocks.schema = { type: "string", title: "内容" };
  const shared = {
    id, revision: 1, name: "共享草稿", packageKey: "task-form-fixture", workflowKey: "capture",
    packageHash: `test-${mocks.hash}`, parameters: "共享内容", hasParameters: true,
    pending: false, bindingToken: null, launchId: "shared-launch",
    workflow: { name: "Task", inputSchema: mocks.schema },
  };
  mocks.getDraft.mockResolvedValue(shared);
  const first = render(<Page path={path} />);
  fireEvent.change(await screen.findByLabelText("草稿名称"), { target: { value: "本地修改" } });
  first.unmount();
  mocks.getDraft.mockResolvedValue({ ...shared, revision: 2, name: "另一窗口", pending: true, bindingToken: "other-review" });
  mocks.saveDraft.mockRejectedValueOnce(new ApiRequestError({
    status: 409, code: "draft_conflict", message: "Draft changed", details: [],
  }));
  const resumed = render(<Page path={path} />);
  expect(await screen.findByLabelText("草稿名称")).toHaveValue("本地修改");
  fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
  fireEvent.click(await screen.findByRole("button", { name: "另存为新草稿" }));
  await waitFor(() => expect(mocks.saveDraft).toHaveBeenCalledTimes(2));
  const copy = mocks.saveDraft.mock.calls[1][0];
  expect(copy).toMatchObject({ name: "本地修改", revision: 0, pending: false, bindingToken: null });
  expect(copy.launchId).not.toBe(shared.launchId);
  const copyPath = `/tasks/new?draftId=${copy.id}`;
  await waitFor(() => expect(screen.getByLabelText("Current route").textContent).toBe(copyPath));
  resumed.unmount();
  render(<Page path={copyPath} />);
  expect(await screen.findByLabelText("草稿名称")).toHaveValue("本地修改");
  expect(mocks.launch).not.toHaveBeenCalled();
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

it("recovers a preset missing a newly required empty group before preparation and launch", async () => {
  mocks.schema = {
    type: "object",
    properties: {
      text: { type: "string", title: "原文" },
      options: { type: "object", title: "附加选项", properties: {} },
      note: { type: "string", "x-signaldeck-schema": "signaldeck.schema/2", default: "建议" },
    },
    required: ["text", "options"],
  };
  mocks.preset = {
    id: `older-${mocks.hash}`, name: "旧版输入", packageKey: "task-form-fixture", workflowKey: "capture",
    packageHash: "earlier-revision", isFavorite: false, isPinned: false, currentPackageHash: `test-${mocks.hash}`,
    hasParameters: true, parameters: { text: "  原文\n" }, needsRevalidation: true,
    validationStatus: "invalid", validationErrors: [{ code: "invalid_value" }],
  };
  mocks.launch.mockResolvedValue({ id: "repaired-input-run" });
  render(<Page path={`/tasks/new?presetId=${mocks.preset.id}`} />);
  const start = screen.getByRole("button", { name: "开始任务" });
  expect(start).toBeDisabled();
  expect(mocks.prepare).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "将附加选项设为空字段组" }));
  await waitFor(() => expect(start).toBeEnabled());
  const expected = { text: "  原文\n", options: {} };
  expect(mocks.prepare.mock.calls.at(-1)![0].parameters).toEqual(expected);
  expect(mocks.launch).not.toHaveBeenCalled();
  fireEvent.click(start);
  await waitFor(() => expect(screen.getByLabelText("Current route")).toHaveTextContent("/runs/repaired-input-run"));
  expect(mocks.launch.mock.calls[0][0].parameters).toEqual(expected);
  expect(mocks.save).not.toHaveBeenCalled();
});
