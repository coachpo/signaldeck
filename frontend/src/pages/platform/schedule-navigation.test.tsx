import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { hasRetainedWork } from "@/lib/retained-work";
import { queryKeys } from "@/lib/query-keys";
import { scheduleCreationDrafts, scheduleDrafts, scheduleTriggerDrafts } from "./schedule-drafts";
import { SchedulesPage } from "./schedule-list";
import { SchedulePage } from "./schedules";

afterEach(() => {
  vi.unstubAllGlobals();
  scheduleCreationDrafts.clear();
  scheduleDrafts.clear();
  scheduleTriggerDrafts.clear();
});

const task = {
  name: "每天整理",
  packageKey: "reading",
  workflowKey: "collect",
  parameters: { topic: "原有主题" },
  executionOptions: { agentBudgets: { writer: { maxTokens: 300 } } },
};
const saved = {
  ...task,
  id: "s1", revision: 1, syncedRevision: 1, syncStatus: "synced", syncErrorCode: null as string | null,
  cron: "0 9 * * *", timeZone: "UTC", overlapPolicy: "skip", catchupWindowSeconds: 60, paused: false,
};
function packages(maxLength = 100) {
  return { items: [{
    key: task.packageKey,
    definition: {
      metadata: { description: "" },
      agents: { writer: { name: "整理助手" } },
      workflows: {
        collect: {
          name: "整理资料",
          inputSchema: {
            type: "object", required: ["topic"],
            properties: { topic: { type: "string", title: "主题", maxLength } },
          },
          nodes: { write: { uses: "writer" } },
        },
      },
    },
  }] };
}
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

function openPages(pathname = "/scheduled-tasks/s1", inherited = task, staleTime = 0) {
  const router = createMemoryRouter([
    { path: "/scheduled-tasks", element: <SchedulesPage /> },
    { path: "/scheduled-tasks/new", element: <SchedulePage /> },
    { path: "/scheduled-tasks/:scheduleId", element: <SchedulePage /> },
  ], { initialEntries: [{ pathname, state: { scheduleInput: inherited } }] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime }, mutations: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  return { client, router, view };
}

function serveSchedule({
  catalog = () => json(packages()),
  current = () => saved,
  beforeRead,
  missing,
  write,
}: {
  catalog?: () => Response;
  current?: () => typeof saved | (typeof saved)[];
  beforeRead?: () => Promise<Response | void>;
  missing?: () => string | undefined;
  write: (url: string, body: Record<string, unknown>) => Response | Promise<Response>;
}) {
  vi.stubGlobal("fetch", vi.fn(async (url: string, options: RequestInit) => {
    if (options.method === "DELETE") return write(url, {});
    if (options.method !== "GET") return write(url, JSON.parse(String(options.body)));
    if (url.endsWith("/workflow-packages")) return catalog();
    const absent = missing?.();
    if (absent && (url.endsWith(`/schedules/${absent}`) || url.endsWith(`/schedules/${absent}/fires`)))
      return new Response(JSON.stringify({ code: "schedule_not_found", message: "Missing" }), {
        status: 404, headers: { "content-type": "application/json" },
      });
    const snapshot = current();
    const items = Array.isArray(snapshot) ? snapshot : [snapshot];
    const detail = items.find(({ id }) => url.endsWith(`/schedules/${encodeURIComponent(id)}`));
    if (url.endsWith("/schedules") || detail) {
      const response = await beforeRead?.();
      if (response) return response;
    }
    if (url.endsWith("/schedules")) return json({ items });
    if (detail) return json(detail);
    if (url.endsWith("/fires")) return json({ items: [] });
    if (url.endsWith("/preview")) return json({
      scope: "applied", paused: false, timeZone: "UTC", times: [],
      observedAt: "2026-09-12T08:00:00Z", desiredRevision: 1, syncedRevision: 1,
    });
    throw new Error(`Unexpected request: ${url}`);
  }));
}

it("keeps each inherited creation draft when history jumps directly between two new schedules", async () => {
  const first = { ...task, name: "第一份安排" };
  const second = { ...task, name: "第二份安排", parameters: { topic: "另一份主题" } };
  let stored = saved;
  const write = vi.fn((_url: string, body: Record<string, unknown>) => {
    stored = { ...saved, ...body, id: String(body.requestId) };
    return json(stored);
  });
  serveSchedule({ current: () => stored, write });
  const path = "/scheduled-tasks/new";
  const { router } = openPages(path, first);
  fireEvent.change(await screen.findByLabelText("主题"), { target: { value: "第一份修改" } });
  await act(() => router.navigate("/scheduled-tasks"));
  await act(() => router.navigate(path, { state: { scheduleInput: second } }));
  expect(await screen.findByLabelText("主题")).toHaveValue("另一份主题");
  fireEvent.change(screen.getByLabelText("主题"), { target: { value: "第二份修改" } });
  await act(() => router.navigate(-2));
  expect(await screen.findByLabelText("安排名称")).toHaveValue(first.name);
  expect(screen.getByLabelText("主题")).toHaveValue("第一份修改");
  await act(() => router.navigate(2));
  expect(await screen.findByLabelText("主题")).toHaveValue("第二份修改");
  await act(() => router.navigate(-2));
  fireEvent.click(await screen.findByRole("button", { name: "启用自动执行" }));
  await screen.findByText("安排已生效");
  expect(write).toHaveBeenCalledOnce();
  expect(write.mock.calls[0][1]).toMatchObject({ name: first.name, parameters: { topic: "第一份修改" } });
  await act(() => router.navigate(path, { state: { scheduleInput: second } }));
  expect(await screen.findByLabelText("主题")).toHaveValue("第二份修改");
});

it("creates a separate schedule when an edited schedule is named like a new draft key", async () => {
  const existing = { ...saved, id: "new:null" };
  let items = [existing];
  const write = vi.fn((_url: string, body: Record<string, unknown>) => {
    const created = { ...saved, ...body, id: String(body.requestId) };
    items = [...items, created];
    return json(created);
  });
  serveSchedule({ current: () => items, write });
  const { router } = openPages("/scheduled-tasks");
  fireEvent.click(await screen.findByRole("link", { name: "查看 每天整理" }));
  fireEvent.change(await screen.findByLabelText("安排名称"), { target: { value: "现有安排的草稿" } });
  await act(() => router.navigate("/scheduled-tasks"));
  fireEvent.click(await screen.findByRole("link", { name: "安排重复执行" }));
  expect(await screen.findByLabelText("安排名称")).toHaveValue("");
  fireEvent.keyDown(screen.getByRole("combobox", { name: "选择任务" }), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: "整理资料" }));
  fireEvent.change(await screen.findByRole("textbox", { name: "主题" }), { target: { value: "全新主题" } });
  fireEvent.click(screen.getByRole("button", { name: "启用自动执行" }));
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  const [url, body] = write.mock.calls[0];
  expect(url).toMatch(/\/schedules$/);
  expect(fetch).toHaveBeenCalledWith(url, expect.objectContaining({ method: "POST" }));
  expect(body).toMatchObject({ requestId: expect.any(String), parameters: { topic: "全新主题" } });
  expect(body.requestId).not.toBe(existing.id);
  await waitFor(() => expect(router.state.location.pathname).toBe(`/scheduled-tasks/${body.requestId}`));
  await screen.findByText("安排已生效");
  expect(screen.getByRole("textbox", { name: "主题" })).toHaveValue("全新主题");
  await act(() => router.navigate("/scheduled-tasks"));
  fireEvent.click(await screen.findByRole("link", { name: "查看 每天整理" }));
  expect(await screen.findByLabelText("安排名称")).toHaveValue("现有安排的草稿");
});

it("keeps a pending trigger on its saved schedule instead of locking a new draft", async () => {
  const ids: unknown[] = [];
  serveSchedule({
    current: () => ({ ...saved, id: "new:null" }),
    write: (_url, { triggerId }) => {
      ids.push(triggerId);
      if (ids.length === 1) throw new TypeError("response lost");
      return json({ triggerId, scheduleId: "new:null", status: "accepted" });
    },
  });
  const { router } = openPages("/scheduled-tasks");
  fireEvent.click(await screen.findByRole("button", { name: "立即执行" }));
  await screen.findByText("暂时未能完成操作");
  fireEvent.click(screen.getByRole("link", { name: "安排重复执行" }));
  expect(await screen.findByLabelText("安排名称")).toBeEnabled();
  await act(() => router.navigate("/scheduled-tasks"));
  fireEvent.click(await screen.findByRole("button", { name: "确认执行请求" }));
  await screen.findByText("已请求执行，打开安排可跟进结果。");
  expect(ids).toEqual([expect.any(String), ids[0]]);
});

it("fits an inherited result title to the schedule without truncating user edits or inputs", async () => {
  const title = "题".repeat(199) + "𠮷" + "长".repeat(100);
  const write = vi.fn((_url: string, body: Record<string, unknown>) => json({ ...saved, ...body }));
  serveSchedule({ write });
  openPages("/scheduled-tasks/new", { ...task, name: title });
  await screen.findByRole("textbox", { name: "主题" });
  const name = screen.getByLabelText("安排名称");
  const start = screen.getByRole("button", { name: "启用自动执行" });
  expect(name).toHaveValue("题".repeat(199) + "𠮷");
  fireEvent.change(name, { target: { value: title } });
  expect(name).toHaveValue(title);
  expect(screen.getByText(/安排名称最多 200 个字符/)).toBeVisible();
  expect(start).toBeDisabled();
  fireEvent.change(name, { target: { value: "核对过的安排" } });
  fireEvent.click(start);
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  expect(write.mock.calls[0][1]).toMatchObject({ ...task, name: "核对过的安排" });
});

it.each(["removed", "changed"])("can still confirm the original creation after its task is %s", async (change) => {
  const requests: Record<string, unknown>[] = [];
  let stored = saved;
  serveSchedule({
    catalog: () => json(!requests.length ? packages() : change === "removed" ? { items: [] } : packages(2)),
    current: () => stored,
    write: (_url, body) => {
      requests.push(body);
      if (requests.length === 1) {
        stored = { ...saved, ...body, id: String(body.requestId) };
        throw new TypeError("response lost");
      }
      return json(stored);
    },
  });
  const { view } = openPages("/scheduled-tasks/new");
  await screen.findByRole("textbox", { name: "主题" });
  fireEvent.click(screen.getByRole("button", { name: "启用自动执行" }));
  await screen.findByText("暂时未能完成操作");
  view.unmount();
  const { router } = openPages("/scheduled-tasks/new");
  if (change === "changed") await screen.findByText(/请勿超过 2 个字符/);
  expect(screen.getByRole("textbox", { name: "安排名称" })).toBeDisabled();
  const retry = screen.getByRole("button", { name: "启用自动执行" });
  expect(retry).toBeEnabled();
  fireEvent.click(retry);
  expect(await screen.findByText("安排已生效")).toBeVisible();
  expect(requests[0]).toMatchObject({ ...task, requestId: expect.any(String) });
  expect(requests).toEqual([requests[0], requests[0]]);
  expect(router.state.location.pathname).toBe(`/scheduled-tasks/${requests[0].requestId}`);
  expect(hasRetainedWork()).toBe(false);
});

it("frees the new editor once the lost creation is found, even after the saved schedule changes", async () => {
  const requests: Record<string, unknown>[] = [];
  let stored = saved;
  serveSchedule({
    current: () => stored,
    write: (_url, body) => {
      requests.push(body);
      if (requests.length === 1) {
        stored = { ...saved, ...body, id: String(body.requestId) };
        throw new TypeError("response lost");
      }
      stored = { ...stored, ...body, revision: 2, syncedRevision: 2 };
      return json(stored);
    },
  });
  const { router } = openPages("/scheduled-tasks");
  fireEvent.click(await screen.findByRole("link", { name: "安排重复执行" }));
  fireEvent.keyDown(await screen.findByRole("combobox", { name: "选择任务" }), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: "整理资料" }));
  fireEvent.change(await screen.findByLabelText("主题"), { target: { value: "保存的主题" } });
  fireEvent.click(screen.getByRole("button", { name: "启用自动执行" }));
  await screen.findByText("暂时未能完成操作");
  fireEvent.click(screen.getByRole("link", { name: "查看此安排的状态" }));
  await screen.findByText("安排已生效");
  expect(screen.getByLabelText("主题")).toHaveValue("保存的主题");
  fireEvent.change(screen.getByLabelText("安排名称"), { target: { value: "已修改" } });
  fireEvent.click(screen.getByRole("button", { name: "保存安排" }));
  await screen.findByText(/安排已保存/);
  await act(() => router.navigate("/scheduled-tasks"));
  fireEvent.click(await screen.findByRole("link", { name: "安排重复执行" }));
  expect(await screen.findByLabelText("安排名称")).toBeEnabled();
  expect(screen.getByLabelText("安排名称")).toHaveValue("");
  expect(screen.queryByText(/尚未确认新安排/)).not.toBeInTheDocument();
  expect(hasRetainedWork()).toBe(false);
  expect(requests).toEqual([
    expect.objectContaining({ requestId: stored.id, parameters: { topic: "保存的主题" } }),
    expect.objectContaining({ name: "已修改" }),
  ]);
  expect(requests[1]).not.toHaveProperty("requestId");
});

it.each(["missing", "same name"])("retains the original creation when a detail is not confirmation (%s)", async (mode) => {
  const requests: Record<string, unknown>[] = [];
  let stored = saved;
  serveSchedule({
    current: () => stored,
    missing: () => mode === "missing" && requests.length === 1 ? String(requests[0].requestId) : undefined,
    write: (_url, body) => {
      requests.push(body);
      if (requests.length === 1) throw new TypeError("response lost");
      stored = { ...saved, ...body, id: String(body.requestId) };
      return json(stored);
    },
  });
  const { router } = openPages("/scheduled-tasks/new");
  await screen.findByLabelText("主题");
  fireEvent.click(screen.getByRole("button", { name: "启用自动执行" }));
  await screen.findByText("暂时未能完成操作");
  if (mode === "missing") {
    fireEvent.click(screen.getByRole("link", { name: "查看此安排的状态" }));
    await screen.findByText("暂时找不到这项内容");
  } else {
    await act(() => router.navigate("/scheduled-tasks/s1"));
    await screen.findByText("安排已生效");
  }
  await act(() => router.navigate(-1));
  expect(await screen.findByLabelText("安排名称")).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "启用自动执行" }));
  await screen.findByText("安排已生效");
  expect(requests).toEqual([requests[0], requests[0]]);
  expect(router.state.location.pathname).toBe(`/scheduled-tasks/${requests[0].requestId}`);
});

it.each(["deleted", "history unavailable", "confirmation unavailable"])("settles a lost creation only on confirmed archive: %s", async (mode) => {
  const requests: Record<string, unknown>[] = [];
  let stored = saved;
  serveSchedule({
    current: () => stored,
    write: (_url, body) => {
      requests.push(body);
      if (requests.length === 1) throw new TypeError("response lost");
      if (mode === "deleted" && body.requestId === requests[0].requestId)
        return new Response(JSON.stringify({ code: "schedule_identity_conflict" }), { status: 409 });
      stored = { ...saved, ...body, id: String(body.requestId) };
      return json(stored);
    },
  });
  const serve = fetch;
  let lookups = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, options: RequestInit) => {
    if (requests.length === 1) {
      const path = `/schedules/${requests[0].requestId}`;
      if (url.endsWith(path)) {
        if (++lookups > 1 && mode === "confirmation unavailable") return new Response(null, { status: 503 });
        return new Response(JSON.stringify({ code: "schedule_not_found", message: "Missing" }), {
          status: 404, headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith(path + "/fires"))
        return mode === "history unavailable" ? new Response(null, { status: 503 }) : json({ items: [] });
    }
    return serve(url, options);
  }));
  const { router } = openPages("/scheduled-tasks/new");
  await screen.findByLabelText("主题");
  fireEvent.click(screen.getByRole("button", { name: "启用自动执行" }));
  await screen.findByText("暂时未能完成操作");
  fireEvent.click(screen.getByRole("link", { name: "查看此安排的状态" }));
  if (mode === "deleted") await screen.findByText("安排已删除");
  else await screen.findByRole("button", { name: "重试" });
  expect(lookups).toBe(mode === "history unavailable" ? 1 : 2);
  await act(() => router.navigate(-1));
  const name = await screen.findByLabelText("安排名称");
  if (mode === "deleted") {
    expect(name).toBeEnabled();
    expect(hasRetainedWork()).toBe(false);
    fireEvent.change(name, { target: { value: "新安排" } });
  } else {
    expect(name).toBeDisabled();
    expect(hasRetainedWork()).toBe(true);
  }
  fireEvent.click(screen.getByRole("button", { name: "启用自动执行" }));
  await screen.findByText("安排已生效");
  expect(requests).toHaveLength(2);
  if (mode === "deleted") expect(requests[1].requestId).not.toBe(requests[0].requestId);
  else expect(requests[1]).toEqual(requests[0]);
});

it.each(["accepted", "lost"])("settles a creation in its reopened editor without redirecting it: %s", async (outcome) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const requests: Record<string, unknown>[] = [];
  let stored = saved;
  serveSchedule({
    current: () => stored,
    write: async (_url, body) => {
      requests.push(body);
      stored = { ...saved, ...body, id: String(body.requestId) };
      if (requests.length === 1) {
        await gate;
        if (outcome === "lost") throw new TypeError("response lost");
      }
      return json(stored);
    },
  });
  const { router, client } = openPages("/scheduled-tasks/new", task, 15_000);
  await screen.findByLabelText("主题");
  fireEvent.change(screen.getByLabelText("安排名称"), { target: { value: "已提交的安排" } });
  fireEvent.click(screen.getByRole("button", { name: "启用自动执行" }));
  await waitFor(() => expect(requests).toHaveLength(1));
  await act(() => router.navigate("/scheduled-tasks"));
  await act(() => router.navigate(-1));
  expect(await screen.findByLabelText("安排名称")).toBeDisabled();
  release();
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(router.state.location.pathname).toBe("/scheduled-tasks/new");
  expect(requests).toHaveLength(1);
  if (outcome === "accepted") {
    await waitFor(() => expect(screen.getByLabelText("安排名称")).toBeEnabled());
    expect(screen.queryByText(/尚未确认新安排/)).not.toBeInTheDocument();
    expect(hasRetainedWork()).toBe(false);
    fireEvent.change(screen.getByLabelText("安排名称"), { target: { value: "新安排" } });
  } else {
    expect(screen.getByLabelText("安排名称")).toBeDisabled();
    expect(screen.getByLabelText("安排名称")).toHaveValue("已提交的安排");
    expect(hasRetainedWork()).toBe(true);
  }
  fireEvent.click(screen.getByRole("button", { name: "启用自动执行" }));
  await screen.findByText("安排已生效");
  expect(requests).toHaveLength(2);
  if (outcome === "accepted") {
    expect(requests[1].requestId).not.toBe(requests[0].requestId);
    expect(requests[1]).toMatchObject({ ...task, name: "新安排" });
  } else expect(requests[1]).toEqual(requests[0]);
});

it("does not retire a second new draft when the first POST arrives after its detail was read", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let stored = saved;
  const requests: Record<string, unknown>[] = [];
  serveSchedule({
    current: () => stored,
    write: async (_url, body) => {
      requests.push(body);
      stored = { ...saved, ...body, id: String(body.requestId) };
      await gate;
      return json(stored);
    },
  });
  const { router, client } = openPages("/scheduled-tasks/new");
  await screen.findByLabelText("主题");
  fireEvent.click(screen.getByRole("button", { name: "启用自动执行" }));
  await waitFor(() => expect(requests).toHaveLength(1));
  fireEvent.click(screen.getByRole("link", { name: "查看此安排的状态" }));
  await screen.findByText("安排已生效");
  await act(() => router.navigate(-1));
  const name = await screen.findByLabelText("安排名称");
  expect(name).toBeEnabled();
  fireEvent.change(name, { target: { value: "下一份安排" } });
  release();
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(router.state.location.pathname).toBe("/scheduled-tasks/new");
  await act(() => router.navigate("/scheduled-tasks"));
  await act(() => router.navigate(-1));
  expect(await screen.findByLabelText("安排名称")).toHaveValue("下一份安排");
  fireEvent.click(screen.getByRole("button", { name: "启用自动执行" }));
  await screen.findByText("安排已生效");
  expect(requests).toHaveLength(2);
  expect(requests[1].requestId).not.toBe(requests[0].requestId);
  expect(requests[1].name).toBe("下一份安排");
});

it.each([
  ["create", "loading"], ["save", "loading"], ["delete", "loading"],
  ["create", "unmounted"], ["save", "unmounted"], ["delete", "unmounted"],
])("keeps a late %s receipt from interrupting navigation (%s)", async (action, stage) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let openPage!: () => void;
  const page = new Promise<void>((resolve) => { openPage = resolve; });
  let stored = saved;
  let deleted = false;
  const write = vi.fn(async (_url: string, body: Record<string, unknown>) => {
    await gate;
    if (action === "delete") {
      deleted = true;
      return new Response(null, { status: 204 });
    }
    stored = { ...stored, ...body, id: String(body.requestId ?? stored.id), revision: 2, syncedRevision: 2 };
    return json(stored);
  });
  serveSchedule({ write, current: () => stored, missing: () => deleted ? saved.id : undefined });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([
    { path: "/scheduled-tasks/new", element: <SchedulePage /> },
    { path: "/scheduled-tasks/:scheduleId", element: <SchedulePage /> },
    { path: "/scheduled-tasks", element: <SchedulesPage /> },
    { path: "/attention", lazy: async () => { await page; return { Component: () => <p>执行更新列表</p> }; } },
  ], { initialEntries: [{ pathname: action === "create" ? "/scheduled-tasks/new" : "/scheduled-tasks/s1", state: { scheduleInput: task } }] });
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  await screen.findByLabelText("主题");
  if (action === "delete") {
    fireEvent.click(screen.getByRole("button", { name: "删除安排" }));
    fireEvent.click(await screen.findByRole("button", { name: "删除" }));
  } else {
    fireEvent.change(screen.getByLabelText("安排名称"), { target: { value: "已提交" } });
    fireEvent.click(screen.getByRole("button", { name: action === "save" ? "保存安排" : "启用自动执行" }));
  }
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  act(() => { void router.navigate("/attention"); });
  await waitFor(() => expect(router.state.navigation.location?.pathname).toBe("/attention"));
  if (stage === "unmounted") {
    openPage();
    await screen.findByText("执行更新列表");
  }
  release();
  try {
    await waitFor(() => expect(client.isMutating()).toBe(0));
    if (stage === "loading") expect(router.state.navigation.location?.pathname).toBe("/attention");
    else expect(router.state.location.pathname).toBe("/attention");
  } finally { openPage(); }
  await screen.findByText("执行更新列表");
  expect(router.state.location.pathname).toBe("/attention");
  expect(write).toHaveBeenCalledOnce();
});

it("never resubmits a created schedule as an edit while a lazy destination is still loading", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let openPage!: () => void;
  const page = new Promise<void>((resolve) => { openPage = resolve; });
  const write = vi.fn(async (_url: string, body: Record<string, unknown>) => {
    await gate;
    return json({ ...saved, ...body, id: String(body.requestId) });
  });
  serveSchedule({ write });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([
    { path: "/scheduled-tasks/new", element: <SchedulePage /> },
    { path: "/attention", lazy: async () => { await page; return { Component: () => <p>执行更新列表</p> }; } },
  ], { initialEntries: [{ pathname: "/scheduled-tasks/new", state: { scheduleInput: task } }] });
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  fireEvent.change(await screen.findByLabelText("主题"), { target: { value: "首份修改" } });
  fireEvent.click(screen.getByRole("button", { name: "启用自动执行" }));
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  act(() => { void router.navigate("/attention"); });
  await waitFor(() => expect(router.state.navigation.location?.pathname).toBe("/attention"));
  release();
  try {
    await waitFor(() => expect(client.isMutating()).toBe(0));
    await waitFor(() => expect(screen.getByLabelText("主题")).toBeEnabled());
    expect(screen.getByLabelText("主题")).toHaveValue(task.parameters.topic);
    fireEvent.change(screen.getByLabelText("主题"), { target: { value: "独立的下一份" } });
    fireEvent.click(screen.getByRole("button", { name: "启用自动执行" }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(write.mock.calls[1][0]).toMatch(/\/schedules$/);
    expect(write.mock.calls[1][1]).toMatchObject({ parameters: { topic: "独立的下一份" }, requestId: expect.any(String) });
    expect(write.mock.calls[1][1].requestId).not.toBe(write.mock.calls[0][1].requestId);
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(router.state.navigation.location?.pathname).toBe("/attention");
  } finally { openPage(); }
  await screen.findByText("执行更新列表");
});

it("allows pausing with unmodified old inputs but rejects invalid edits under the new task", async () => {
  const requests: Record<string, unknown>[] = [];
  let stored = saved;
  serveSchedule({
    catalog: () => json(packages(2)),
    current: () => stored,
    write: (_url, body) => {
      requests.push(body);
      stored = { ...saved, ...body, revision: requests.length + 1, syncedRevision: requests.length + 1 };
      return json(stored);
    },
  });
  openPages();
  await screen.findByText(/请勿超过 2 个字符/);
  expect(screen.queryByText(/有尚未保存的修改/)).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "立即执行" })).toBeDisabled();
  fireEvent.keyDown(screen.getByRole("combobox", { name: "自动执行状态" }), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: "暂停自动执行" }));
  fireEvent.change(screen.getByLabelText("当地时间"), { target: { value: "10:00" } });
  const save = screen.getByRole("button", { name: "保存安排" });
  expect(save).toBeEnabled();
  fireEvent.click(save);
  await screen.findByText(/安排已保存/);
  expect(screen.getByText(/未来自动执行已暂停/)).toBeVisible();
  expect(requests).toEqual([expect.objectContaining({ ...task, paused: true, cron: "0 10 * * *" })]);
  fireEvent.change(screen.getByRole("textbox", { name: "主题" }), { target: { value: "未核实的输入" } });
  expect(save).toBeDisabled();
  fireEvent.click(save);
  expect(requests).toHaveLength(1);
  fireEvent.change(screen.getByRole("textbox", { name: "主题" }), { target: { value: "有效" } });
  fireEvent.click(save);
  await waitFor(() => expect(requests[1]).toMatchObject({ parameters: { topic: "有效" }, paused: true }));
});

it("revalidates old inputs when changing the saved budget", async () => {
  const write = vi.fn(() => json(saved));
  serveSchedule({ catalog: () => json(packages(2)), write });
  openPages();
  await screen.findByText(/请勿超过 2 个字符/);
  const save = screen.getByRole("button", { name: "保存安排" });
  expect(save).toBeEnabled();
  fireEvent.click(screen.getByText(/用量与时间限制 ·/));
  fireEvent.click(screen.getByRole("button", { name: "恢复工作流默认设置" }));
  expect(save).toBeDisabled();
  fireEvent.click(save);
  expect(write).not.toHaveBeenCalled();
});

it("keeps an edit equal to a cached list item when the detail already has a newer revision", async () => {
  let stored = saved;
  const write = vi.fn((_url: string, body: Record<string, unknown>) => {
    stored = { ...stored, ...body, revision: 3, syncedRevision: 3 };
    return json(stored);
  });
  serveSchedule({ current: () => stored, write });
  const { router } = openPages("/scheduled-tasks", task, 15_000);
  const open = await screen.findByRole("link", { name: "查看 每天整理" });
  stored = { ...saved, revision: 2, syncedRevision: 2, parameters: { topic: "另一窗口的新主题" } };
  fireEvent.click(open);
  const topic = await screen.findByRole("textbox", { name: "主题" });
  expect(topic).toHaveValue("另一窗口的新主题");
  fireEvent.change(topic, { target: { value: saved.parameters.topic } });
  await act(() => router.navigate("/scheduled-tasks"));
  const start = await screen.findByRole("button", { name: "立即执行" });
  expect(start).toBeDisabled();
  fireEvent.click(start);
  expect(write).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "暂停" }));
  await screen.findByText(/已暂停未来自动执行/);
  expect(write.mock.calls[0][1]).toMatchObject({ paused: true, parameters: { topic: "另一窗口的新主题" } });
  fireEvent.click(screen.getByRole("link", { name: "查看 每天整理" }));
  expect(await screen.findByRole("textbox", { name: "主题" })).toHaveValue(saved.parameters.topic);
  expect(screen.getByText(/有尚未保存的修改/)).toBeVisible();
});

it.each([true, false])("preserves the displayed revision after the inactive detail is collected (draft: %s)", async (edited) => {
  let stored = saved;
  const write = vi.fn((_url: string, body: Record<string, unknown>) => {
    stored = { ...stored, ...body, revision: 3, syncedRevision: 3 };
    return json(stored);
  });
  serveSchedule({ current: () => stored, write });
  const { client, router } = openPages("/scheduled-tasks", task, 15_000);
  const open = await screen.findByRole("link", { name: "查看 每天整理" });
  stored = { ...saved, revision: 2, syncedRevision: 2, parameters: { topic: "另一窗口的新主题" } };
  fireEvent.click(open);
  const topic = await screen.findByRole("textbox", { name: "主题" });
  expect(topic).toHaveValue("另一窗口的新主题");
  if (edited) fireEvent.change(topic, { target: { value: saved.parameters.topic } });
  await act(() => router.navigate("/scheduled-tasks"));
  const start = await screen.findByRole("button", { name: "立即执行" });
  if (edited) expect(start).toBeDisabled();

  // The inactive detail can expire while the list is still on screen.
  client.removeQueries({ queryKey: queryKeys.platform.schedules.detail(saved.id), exact: true });
  fireEvent.click(screen.getByRole("link", { name: "安排重复执行" }));
  await screen.findByRole("button", { name: "启用自动执行" });
  await act(() => router.navigate(-1));
  if (edited) expect(await screen.findByRole("button", { name: "立即执行" })).toBeDisabled();
  fireEvent.click(await screen.findByRole("button", { name: "暂停" }));
  await screen.findByText(/已暂停未来自动执行/);
  expect(write.mock.calls[0][1]).toMatchObject({ paused: true, parameters: { topic: "另一窗口的新主题" } });
  fireEvent.click(screen.getByRole("link", { name: "查看 每天整理" }));
  expect(await screen.findByRole("textbox", { name: "主题" })).toHaveValue(edited ? saved.parameters.topic : "另一窗口的新主题");
});

it.each([
  ["/scheduled-tasks/s1", "保存安排"],
  ["/scheduled-tasks", "暂停"],
])("prevents a conflicting edit or start during a save on %s", async (path, action) => {
  let finish!: () => void;
  let stored = saved;
  const write = vi.fn((_url: string, body: Record<string, unknown>) =>
    new Promise<Response>((resolve) => {
      finish = () => {
        stored = { ...saved, ...body, revision: 2, syncedRevision: 2 };
        resolve(json(stored));
      };
    }));
  serveSchedule({ current: () => stored, write });
  openPages(path);
  const topic = action === "保存安排" ? await screen.findByRole("textbox", { name: "主题" }) : null;
  if (topic) fireEvent.change(topic, { target: { value: "保存的主题" } });
  fireEvent.click(await screen.findByRole("button", { name: action }));
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  if (topic) expect(topic).toBeDisabled();
  const start = screen.getByRole("button", { name: "立即执行" });
  expect(start).toBeDisabled();
  fireEvent.click(start);
  finish();
  await waitFor(() => expect(start).toBeEnabled());
  if (topic) {
    expect(topic).toBeEnabled();
    expect(topic).toHaveValue("保存的主题");
  } else {
    expect(screen.getByRole("button", { name: "恢复" })).toBeVisible();
  }
  expect(write).toHaveBeenCalledTimes(1);
});

it("protects the retained schedule edit off-page until the user saves it", async () => {
  let stored = saved;
  serveSchedule({
    current: () => stored,
    write: (_url, body) => {
      stored = { ...saved, ...body, revision: 2, syncedRevision: 2 };
      return json(stored);
    },
  });
  const { router } = openPages();
  fireEvent.change(await screen.findByLabelText("主题"), { target: { value: "继续整理" } });
  await act(() => router.navigate("/scheduled-tasks"));
  const canLeave = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  expect(canLeave()).toBe(false);
  await act(() => router.navigate(-1));
  expect(await screen.findByLabelText("主题")).toHaveValue("继续整理");
  fireEvent.click(screen.getByRole("button", { name: "保存安排" }));
  await screen.findByText(/安排已保存/);
  expect(stored.parameters.topic).toBe("继续整理");
  expect(canLeave()).toBe(true);
});

it("does not bypass an unsaved edit by starting the saved schedule from the list", async () => {
  const write = vi.fn(() => json({ status: "accepted" }));
  serveSchedule({ write });
  const { router } = openPages();
  fireEvent.change(await screen.findByRole("textbox", { name: "主题" }), { target: { value: "改过的主题" } });
  await act(() => router.navigate("/scheduled-tasks"));
  const start = await screen.findByRole("button", { name: "立即执行" });
  expect(start).toBeDisabled();
  expect(screen.getByText(/请先保存/)).toBeVisible();
  fireEvent.click(start);
  expect(write).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("link", { name: "查看 每天整理" }));
  const input = await screen.findByRole("textbox", { name: "主题" });
  expect(input).toHaveValue("改过的主题");
  fireEvent.change(input, { target: { value: task.parameters.topic } });
  await act(() => router.navigate("/scheduled-tasks"));
  expect(await screen.findByRole("button", { name: "立即执行" })).toBeEnabled();
});

it.each([
  { paused: false, edited: true },
  { paused: true, edited: true },
  { paused: false, edited: false },
])("saves without undoing the list's explicit change from paused=$paused (edited=$edited)", async ({ paused, edited }) => {
  let stored = { ...saved, paused };
  const requests: Record<string, unknown>[] = [];
  serveSchedule({
    current: () => stored,
    write: (_url, body) => {
      requests.push(body);
      stored = { ...stored, ...body, revision: requests.length + 1, syncedRevision: requests.length + 1 };
      return json(stored);
    },
  });
  const { router } = openPages();
  const topic = await screen.findByRole("textbox", { name: "主题" });
  if (edited) {
    fireEvent.change(topic, { target: { value: "新主题" } });
    fireEvent.change(screen.getByLabelText("当地时间"), { target: { value: "11:00" } });
  }
  await act(() => router.navigate("/scheduled-tasks"));
  fireEvent.click(await screen.findByRole("button", { name: paused ? "恢复" : "暂停" }));
  await screen.findByText(paused ? /已恢复未来自动执行/ : /已暂停未来自动执行/);
  expect(requests[0]).toMatchObject({ ...task, paused: !paused, cron: saved.cron });
  fireEvent.click(screen.getByRole("link", { name: "查看 每天整理" }));
  expect(await screen.findByRole("textbox", { name: "主题" })).toHaveValue(edited ? "新主题" : task.parameters.topic);
  expect(screen.getByLabelText("当地时间")).toHaveValue(edited ? "11:00" : "09:00");
  fireEvent.click(screen.getByRole("button", { name: "保存安排" }));
  await screen.findByText(/安排已保存/);
  expect(requests[1]).toMatchObject({
    paused: !paused,
    parameters: edited ? { topic: "新主题" } : task.parameters,
    cron: edited ? "0 11 * * *" : saved.cron,
  });
  expect(hasRetainedWork()).toBe(false);
});

it.each(["pending", "stored after failure"])("keeps a list pause that was %s when reopening a draft", async (mode) => {
  let stored = saved;
  const requests: Record<string, unknown>[] = [];
  let complete!: () => void;
  serveSchedule({
    current: () => stored,
    write: (_url, body) => {
      requests.push(body);
      if (requests.length === 1) return new Promise<Response>((resolve) => {
        complete = () => {
          stored = { ...saved, ...body, revision: 2, syncedRevision: 2 };
          if (mode === "stored after failure") {
            stored = { ...stored, syncedRevision: 1, syncStatus: "failed", syncErrorCode: "schedule_sync_failed" };
            resolve(new Response(JSON.stringify({ code: "schedule_sync_failed" }), {
              status: 503, headers: { "content-type": "application/json" },
            }));
          } else resolve(json(stored));
        };
      });
      stored = { ...saved, ...body, revision: 3, syncedRevision: 3 };
      return json(stored);
    },
  });
  const { router } = openPages();
  fireEvent.change(await screen.findByRole("textbox", { name: "主题" }), { target: { value: "继续编辑" } });
  await act(() => router.navigate("/scheduled-tasks"));
  fireEvent.click(await screen.findByRole("button", { name: "暂停" }));
  await waitFor(() => expect(requests).toHaveLength(1));
  if (mode === "stored after failure") {
    complete();
    await screen.findByText(/暂停尚未确认/);
  }
  fireEvent.click(screen.getByRole("link", { name: "查看 每天整理" }));
  const topic = await screen.findByRole("textbox", { name: "主题" });
  const save = screen.getByRole("button", { name: "保存安排" });
  if (mode === "pending") {
    expect(topic).toBeDisabled();
    expect(save).toBeDisabled();
    expect(screen.getByRole("button", { name: "立即执行" })).toBeDisabled();
    complete();
    await screen.findByText(/未来自动执行已暂停/);
  } else {
    await screen.findByText("安排未能生效");
  }
  await waitFor(() => expect(save).toBeEnabled());
  expect(topic).toHaveValue("继续编辑");
  fireEvent.change(screen.getByLabelText("当地时间"), { target: { value: "14:30" } });
  fireEvent.click(save);
  await screen.findByText(/安排已保存/);
  expect(requests).toEqual([
    expect.objectContaining({ paused: true, parameters: saved.parameters, cron: saved.cron }),
    expect.objectContaining({ paused: true, parameters: { topic: "继续编辑" }, cron: "30 14 * * *" }),
  ]);
});

it.each(["/scheduled-tasks", "/scheduled-tasks/s1"])("polls the displayed revision on return to %s", async (path) => {
  let stored = saved;
  const write = vi.fn(() => json({}));
  serveSchedule({ current: () => stored, write });
  const { router } = openPages(path, task, 15_000);
  const list = path === "/scheduled-tasks";
  await screen.findByText(list ? /已启用自动执行/ : "安排已生效");
  stored = { ...saved, revision: 2, syncStatus: "pending" };
  await act(() => router.navigate(list ? "/scheduled-tasks/s1" : "/scheduled-tasks"));
  await screen.findByText(/正在应用修改/);
  await act(() => router.navigate(path));
  await screen.findByText(/正在应用修改/);
  stored = { ...saved, revision: 2, syncedRevision: 2 };
  await screen.findByText(list ? /已启用自动执行/ : "安排已生效", {}, { timeout: 3000 });
  expect(write).not.toHaveBeenCalled();
});

it("does not relock a reconciled save on an unrelated refresh", async () => {
  let stored = saved;
  let release!: () => void;
  let hold = false;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  serveSchedule({
    current: () => stored,
    beforeRead: async () => { if (hold) await gate; },
    write: () => {
      stored = { ...saved, paused: true, revision: 2, syncedRevision: 2 };
      return new Response(null, { status: 503 });
    },
  });
  const { client } = openPages("/scheduled-tasks");
  fireEvent.click(await screen.findByRole("button", { name: "暂停" }));
  const resume = await screen.findByRole("button", { name: "恢复" });
  await waitFor(() => expect(resume).toBeEnabled());
  hold = true;
  try {
    await act(async () => {
      void client.invalidateQueries({ queryKey: queryKeys.platform.schedules.all });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(client.isFetching({ queryKey: queryKeys.platform.schedules.list() })).toBe(1);
    expect(resume).toBeEnabled();
  } finally { release(); }
});

it.each([false, true])("does not queue a stale save while the read after a lost pause is offline (late GET: %s)", async (lateRead) => {
  let stored = saved;
  const writes: Record<string, unknown>[] = [];
  let readingOld = false;
  let releaseOld!: () => void;
  const old = new Promise<void>((resolve) => { releaseOld = resolve; });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  serveSchedule({
    current: () => stored,
    beforeRead: async () => {
      if (readingOld) await old;
      else if (writes.length) await gate;
    },
    write: (_url, body) => {
      writes.push(body);
      stored = { ...stored, ...body, revision: writes.length + 1, syncedRevision: writes.length + 1 };
      if (writes.length === 1) {
        onlineManager.setOnline(false);
        throw new TypeError("response lost");
      }
      return json(stored);
    },
  });
  const { client, router } = openPages("/scheduled-tasks/s1", task, 15_000);
  const detail = { queryKey: queryKeys.platform.schedules.detail(saved.id), exact: true };
  try {
    fireEvent.change(await screen.findByRole("textbox", { name: "主题" }), { target: { value: "继续编辑" } });
    let previous: Promise<void> | undefined;
    if (lateRead) {
      readingOld = true;
      act(() => { previous = client.refetchQueries(detail); });
      expect(client.isFetching(detail)).toBe(1);
      readingOld = false;
    }
    await act(() => router.navigate("/scheduled-tasks"));
    fireEvent.click(await screen.findByRole("button", { name: "暂停" }));
    await screen.findByText("暂时未能完成操作");
    expect(client.getQueryState(queryKeys.platform.schedules.list())?.fetchStatus).toBe("paused");
    expect(screen.getByRole("button", { name: "暂停" })).toBeDisabled();
    releaseOld();
    await previous;
    fireEvent.click(screen.getByRole("link", { name: "查看 每天整理" }));
    const save = await screen.findByRole("button", { name: "保存安排" });
    expect(save).toBeDisabled();
    fireEvent.click(save);
    expect(client.isMutating()).toBe(0);
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(client.isFetching(detail)).toBe(1));
    expect(save).toBeDisabled();
    release();
    await waitFor(() => expect(save).toBeEnabled());
    expect(screen.getByRole("combobox", { name: "自动执行状态" })).toHaveTextContent("暂停自动执行");
    fireEvent.click(save);
    await screen.findByText(/安排已保存/);
    expect(writes).toEqual([
      expect.objectContaining({ paused: true, parameters: saved.parameters }),
      expect.objectContaining({ paused: true, parameters: { topic: "继续编辑" } }),
    ]);
  } finally {
    releaseOld();
    release();
    onlineManager.setOnline(true);
  }
});

it("waits for the stored status across pages after a failed pause before another save", async () => {
  let stored = saved;
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => { resume = resolve; });
  const writes: Record<string, unknown>[] = [];
  serveSchedule({
    current: () => stored,
    beforeRead: async () => { if (writes.length) await gate; },
    write: (_url, body) => {
      writes.push(body);
      if (writes.length === 1) {
        stored = { ...saved, ...body, revision: 2, syncStatus: "failed", syncErrorCode: "schedule_sync_failed" };
        return new Response(JSON.stringify({ code: "schedule_sync_failed" }), {
          status: 503, headers: { "content-type": "application/json" },
        });
      }
      stored = { ...saved, ...body, revision: 3, syncedRevision: 3 };
      return json(stored);
    },
  });
  const { router } = openPages("/scheduled-tasks/s1", task, 15_000);
  fireEvent.change(await screen.findByRole("textbox", { name: "主题" }), { target: { value: "继续编辑" } });
  await act(() => router.navigate("/scheduled-tasks"));
  fireEvent.click(await screen.findByRole("button", { name: "暂停" }));
  await screen.findByText("暂时未能完成操作");
  expect(screen.getByRole("button", { name: "暂停" })).toBeDisabled();
  fireEvent.click(screen.getByRole("link", { name: "查看 每天整理" }));
  const save = await screen.findByRole("button", { name: "保存安排" });
  expect(save).toBeDisabled();
  fireEvent.click(save);
  expect(writes).toHaveLength(1);
  resume();
  await waitFor(() => expect(save).toBeEnabled());
  expect(screen.getByRole("combobox", { name: "自动执行状态" })).toHaveTextContent("暂停自动执行");
  fireEvent.click(save);
  await screen.findByText(/安排已保存/);
  expect(writes[1]).toMatchObject({ paused: true, parameters: { topic: "继续编辑" } });
});

it("keeps a later explicit status selection while other edits are saved", async () => {
  let stored = saved;
  const requests: Record<string, unknown>[] = [];
  serveSchedule({
    current: () => stored,
    write: (_url, body) => {
      requests.push(body);
      stored = { ...stored, ...body, revision: requests.length + 1, syncedRevision: requests.length + 1 };
      return json(stored);
    },
  });
  const { router } = openPages();
  fireEvent.change(await screen.findByRole("textbox", { name: "主题" }), { target: { value: "继续编辑" } });
  await act(() => router.navigate("/scheduled-tasks"));
  fireEvent.click(await screen.findByRole("button", { name: "暂停" }));
  await screen.findByText(/已暂停未来自动执行/);
  fireEvent.click(screen.getByRole("link", { name: "查看 每天整理" }));
  const status = await screen.findByRole("combobox", { name: "自动执行状态" });
  expect(status).toHaveTextContent("暂停自动执行");
  fireEvent.keyDown(status, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: "启用自动执行" }));
  await act(() => router.navigate("/scheduled-tasks"));
  fireEvent.click(await screen.findByRole("link", { name: "查看 每天整理" }));
  fireEvent.click(await screen.findByRole("button", { name: "保存安排" }));
  await screen.findByText(/安排已保存/);
  expect(requests[1]).toMatchObject({ paused: false, parameters: { topic: "继续编辑" } });
});

it("confirms the latest outstanding trigger across detail and list, not the previously accepted one", async () => {
  const ids: unknown[] = [];
  serveSchedule({ write: (_url, { triggerId }) => {
    ids.push(triggerId);
    if (ids.length % 2) throw new TypeError("response lost");
    return json({ triggerId, scheduleId: saved.id, status: "accepted" });
  } });
  const { router } = openPages();
  await screen.findByRole("textbox", { name: "主题" });
  fireEvent.click(screen.getByRole("button", { name: "立即执行" }));
  await screen.findByText("暂时未能完成操作");
  await act(() => router.navigate("/scheduled-tasks"));
  fireEvent.click(await screen.findByRole("button", { name: "确认执行请求" }));
  await screen.findByText("已请求执行，打开安排可跟进结果。");
  expect(ids[1]).toBe(ids[0]);
  expect(hasRetainedWork()).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "立即执行" }));
  await screen.findByText("暂时未能完成操作");
  fireEvent.click(screen.getByRole("link", { name: "查看 每天整理" }));
  await screen.findByRole("textbox", { name: "主题" });
  fireEvent.click(screen.getByRole("button", { name: "确认执行请求" }));
  await screen.findByText("已接受执行请求");
  expect(ids).toHaveLength(4);
  expect(ids[2]).not.toBe(ids[0]);
  expect(ids[3]).toBe(ids[2]);
  expect(hasRetainedWork()).toBe(false);
});

it("stops offering a retry when a response arrives after navigation", async () => {
  let accept!: () => void;
  const write = vi.fn((_url: string, { triggerId }: Record<string, unknown>) =>
    new Promise<Response>((resolve) => {
      accept = () => resolve(json({ scheduleId: saved.id, triggerId, status: "accepted" }));
    }));
  serveSchedule({ write });
  const { router } = openPages();
  await screen.findByRole("textbox", { name: "主题" });
  fireEvent.click(screen.getByRole("button", { name: "立即执行" }));
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  await act(() => router.navigate("/scheduled-tasks"));
  await screen.findByText(/执行请求尚未确认/);
  accept();
  await waitFor(() => expect(screen.queryByText(/执行请求尚未确认/)).not.toBeInTheDocument());
  expect(screen.getByRole("button", { name: "立即执行" })).toBeEnabled();
  expect(hasRetainedWork()).toBe(false);
});

it.each(["/scheduled-tasks", "/scheduled-tasks/s1"])("shows the receipt on %s if the sender has left and the settings cannot be read", async (destination) => {
  const origin = destination === "/scheduled-tasks" ? "/scheduled-tasks/s1" : "/scheduled-tasks";
  let accept!: () => void;
  let unavailable = false;
  const write = vi.fn((_url: string, { triggerId }: Record<string, unknown>) =>
    new Promise<Response>((resolve) => {
      accept = () => resolve(json({ scheduleId: saved.id, triggerId, status: "accepted" }));
    }));
  serveSchedule({
    current: () => [saved, { ...saved, id: "s2", name: "每周汇总" }],
    beforeRead: async () => { if (unavailable) return new Response(null, { status: 503 }); },
    write,
  });
  const { router } = openPages(origin, task, 15_000);
  const start = (await screen.findAllByRole("button", { name: "立即执行" }))[0];
  await waitFor(() => expect(start).toBeEnabled());
  fireEvent.click(start);
  await waitFor(() => expect(write).toHaveBeenCalledOnce());
  await act(() => router.navigate(destination));
  await screen.findByText(/执行请求尚未确认/);
  unavailable = true;
  accept();
  await screen.findByRole("button", { name: "重试" });
  expect(screen.queryByText(/执行请求尚未确认/)).not.toBeInTheDocument();
  expect(screen.getAllByText(/已接受执行请求|已请求执行，打开安排可跟进结果/)).toHaveLength(1);
  expect(hasRetainedWork()).toBe(false);
  await act(() => router.navigate(origin));
  const retry = await screen.findByRole("button", { name: "重试" });
  expect(screen.getAllByText(/已接受执行请求|已请求执行，打开安排可跟进结果/)).toHaveLength(1);
  unavailable = false;
  fireEvent.click(retry);
  await waitFor(() => expect(screen.queryByText(/尚未读到最新设置/)).not.toBeInTheDocument());
  expect(write).toHaveBeenCalledOnce();
});

it("does not revive an old trigger receipt while checking a later pause", async () => {
  let unavailable = false;
  serveSchedule({
    beforeRead: async () => { if (unavailable) return new Response(null, { status: 503 }); },
    write: (url, body) => {
      if (url.endsWith("/trigger"))
        return json({ scheduleId: saved.id, triggerId: body.triggerId, status: "accepted" });
      unavailable = true;
      return new Response(null, { status: 503 });
    },
  });
  const { router } = openPages("/scheduled-tasks");
  fireEvent.click(await screen.findByRole("button", { name: "立即执行" }));
  await screen.findByText(/已请求执行，打开安排可跟进结果/);
  const pause = screen.getByRole("button", { name: "暂停" });
  await waitFor(() => expect(pause).toBeEnabled());
  fireEvent.click(pause);
  await screen.findByRole("button", { name: "重试" });
  fireEvent.click(screen.getByRole("link", { name: "安排重复执行" }));
  await screen.findByRole("button", { name: "启用自动执行" });
  await act(() => router.navigate(-1));
  await screen.findByText(/尚未读到最新设置/);
  expect(screen.queryByText(/已请求执行，打开安排可跟进结果/)).not.toBeInTheDocument();
});

it.each(["refused first", "lost first", "refused then lost", "both refused"])(
  "keeps one trigger identity across overlapping attempts after calendar repair (%s)",
  async (order) => {
    let stored: typeof saved = { ...saved, revision: 2, cron: "70 34 * * *", syncStatus: "failed", syncErrorCode: "schedule_invalid" };
    const ids: unknown[] = [];
    const edits: Record<string, unknown>[] = [];
    let refuseFirst!: () => void;
    let finishSecond!: () => void;
    let unavailable = false;
    const refused = () => new Response(JSON.stringify({ code: "schedule_invalid" }), {
      status: 422, headers: { "content-type": "application/json" },
    });
    serveSchedule({
      current: () => stored,
      beforeRead: async () => { if (unavailable) return new Response(null, { status: 503 }); },
      write: (url, body) => {
        if (!url.endsWith("/trigger")) {
          edits.push(body);
          stored = { ...stored, ...body, revision: 4, syncedRevision: 4 };
          return json(stored);
        }
        ids.push(body.triggerId);
        const accepted = () => json({ scheduleId: saved.id, triggerId: body.triggerId, status: "accepted" });
        if (ids.length === 1) return new Promise<Response>((resolve) => {
          refuseFirst = () => resolve(refused());
        });
        if (ids.length === 2) return new Promise<Response>((resolve, reject) => {
          finishSecond = () => {
            if (order === "both refused") resolve(refused());
            else if (order === "refused first") resolve(accepted());
            else reject(new TypeError("response lost"));
          };
        });
        return accepted();
      },
    });
    const { client, router } = openPages("/scheduled-tasks/s1", task, 15_000);
    await screen.findByRole("textbox", { name: "主题" });
    fireEvent.click(screen.getByRole("button", { name: "立即执行" }));
    await waitFor(() => expect(ids).toHaveLength(1));
    await act(() => router.navigate("/scheduled-tasks"));
    await screen.findByRole("link", { name: "在另一窗口修复安排" });
    if (order !== "both refused")
      stored = { ...saved, revision: 3, syncedRevision: 3, cron: "30 18 * * *" };
    fireEvent.click(screen.getByRole("button", { name: "确认执行请求" }));
    await waitFor(() => expect(ids).toEqual([expect.any(String), ids[0]]));
    unavailable = order === "refused first";
    const [early, late] = order === "lost first" ? [finishSecond, refuseFirst] : [refuseFirst, finishSecond];
    early();
    await waitFor(() => expect(client.isMutating()).toBe(1));
    const pause = screen.getByRole("button", { name: "暂停" });
    expect(pause).toBeDisabled();
    expect(hasRetainedWork()).toBe(true);
    late();
    await waitFor(() => expect(client.isMutating()).toBe(0));
    if (order === "both refused") {
      await waitFor(() => expect(pause).toBeEnabled());
      expect(screen.getByRole("button", { name: "立即执行" })).toBeEnabled();
      expect(hasRetainedWork()).toBe(false);
      return;
    }
    if (order === "refused first") {
      await screen.findByText(/已请求执行，打开安排可跟进结果/);
      expect(pause).toBeDisabled();
      fireEvent.click(pause);
      expect(edits).toHaveLength(0);
      unavailable = false;
      fireEvent.click(await screen.findByRole("button", { name: "重试" }));
      expect(ids).toHaveLength(2);
    } else {
      expect(pause).toBeDisabled();
      expect(hasRetainedWork()).toBe(true);
      fireEvent.click(screen.getByRole("button", { name: "确认执行请求" }));
      await screen.findByText(/已请求执行，打开安排可跟进结果/);
      expect(ids).toEqual([expect.any(String), ids[0], ids[0]]);
    }
    await waitFor(() => expect(pause).toBeEnabled());
    expect(hasRetainedWork()).toBe(false);
    fireEvent.click(pause);
    await screen.findByText(/已暂停未来自动执行/);
    expect(edits).toEqual([expect.objectContaining({ paused: true, cron: "30 18 * * *" })]);
  },
);

it.each(["trigger", "pause"])("a retired receipt cannot take over the settings check for a later %s", async (next) => {
  let releaseFirst!: () => void;
  const ids: unknown[] = [];
  let unavailable = false;
  let failedReads = 0;
  serveSchedule({
    beforeRead: async () => {
      if (unavailable) {
        failedReads++;
        return new Response(null, { status: 503 });
      }
    },
    write: (url, body) => {
      if (!url.endsWith("/trigger")) {
        unavailable = true;
        return new Response(null, { status: 503 });
      }
      const { triggerId } = body;
      ids.push(triggerId);
      const receipt = () => json({ scheduleId: saved.id, triggerId, status: "accepted" });
      if (ids.length === 1) return new Promise<Response>((resolve) => {
        releaseFirst = () => resolve(receipt());
      });
      if (ids.length === 3) unavailable = true;
      return receipt();
    },
  });
  const { client, router } = openPages("/scheduled-tasks/s1", task, 15_000);
  await screen.findByRole("textbox", { name: "主题" });
  fireEvent.click(screen.getByRole("button", { name: "立即执行" }));
  await waitFor(() => expect(ids).toHaveLength(1));
  await act(() => router.navigate("/scheduled-tasks"));
  fireEvent.click(await screen.findByRole("button", { name: "确认执行请求" }));
  await screen.findByText(/已请求执行，打开安排可跟进结果/);
  expect(ids).toEqual([expect.any(String), ids[0]]);
  const command = screen.getByRole("button", { name: next === "trigger" ? "立即执行" : "暂停" });
  await waitFor(() => expect(command).toBeEnabled());
  fireEvent.click(command);
  await screen.findByRole("button", { name: "重试" });
  if (next === "trigger") expect(ids[2]).not.toBe(ids[0]);
  const before = failedReads;
  releaseFirst();
  await waitFor(() => expect(client.isMutating()).toBe(0));
  fireEvent.click(screen.getByRole("link", { name: "查看 每天整理" }));
  const retry = await screen.findByRole("button", { name: "重试" });
  if (next === "trigger") expect(screen.getByText("已接受执行请求")).toBeVisible();
  else expect(screen.queryByText("已接受执行请求")).not.toBeInTheDocument();
  // Only reopening the detail should have requested another read.
  expect(failedReads).toBe(before + 1);
  const save = screen.getByRole("button", { name: "保存安排" });
  expect(save).toBeDisabled();
  unavailable = false;
  fireEvent.click(retry);
  await waitFor(() => expect(save).toBeEnabled());
  expect(ids).toHaveLength(next === "trigger" ? 3 : 2);
});

it("keeps the newer request when the first response arrives after its retry", async () => {
  const ids: unknown[] = [];
  let releaseFirst!: () => void;
  serveSchedule({ write: (_url, { triggerId }) => {
    ids.push(triggerId);
    const accepted = () => json({ scheduleId: saved.id, triggerId, status: "accepted" });
    if (ids.length === 1) return new Promise<Response>((resolve) => {
      releaseFirst = () => resolve(accepted());
    });
    if (ids.length === 3) throw new TypeError("response lost");
    return accepted();
  } });
  const { client, router } = openPages();
  await screen.findByRole("textbox", { name: "主题" });
  fireEvent.click(screen.getByRole("button", { name: "立即执行" }));
  await waitFor(() => expect(ids).toHaveLength(1));
  await act(() => router.navigate("/scheduled-tasks"));
  fireEvent.click(await screen.findByRole("button", { name: "确认执行请求" }));
  await screen.findByText("已请求执行，打开安排可跟进结果。");
  fireEvent.click(screen.getByRole("button", { name: "立即执行" }));
  await screen.findByText("暂时未能完成操作");
  releaseFirst();
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(screen.queryByText(/已请求执行，打开安排可跟进结果/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "确认执行请求" }));
  await screen.findByText("已请求执行，打开安排可跟进结果。");
  expect(ids).toEqual([expect.any(String), ids[0], expect.any(String), ids[2]]);
  expect(ids[2]).not.toBe(ids[0]);
});

it.each(["removed", "changed"])("can still confirm a sent trigger after its task is %s", async (change) => {
  const ids: unknown[] = [];
  serveSchedule({
    catalog: () => json(!ids.length ? packages() : change === "removed" ? { items: [] } : packages(2)),
    write: (_url, { triggerId }) => {
      ids.push(triggerId);
      if (ids.length === 1) throw new TypeError("response lost");
      return json({ triggerId, scheduleId: saved.id, status: "accepted" });
    },
  });
  const { view } = openPages("/scheduled-tasks");
  fireEvent.click(await screen.findByRole("button", { name: "立即执行" }));
  await screen.findByText("暂时未能完成操作");
  view.unmount();
  openPages();
  const confirm = await screen.findByRole("button", { name: "确认执行请求" });
  if (change === "changed") await screen.findByText(/请勿超过 2 个字符/);
  expect(confirm).toBeEnabled();
  fireEvent.click(confirm);
  await screen.findByText("已接受执行请求");
  expect(ids).toEqual([expect.any(String), ids[0]]);
  expect(hasRetainedWork()).toBe(false);
  expect(screen.getByRole("button", { name: "立即执行" })).toBeDisabled();
});

it.each(["/scheduled-tasks", "/scheduled-tasks/s1"])("offers another window for calendar repair without abandoning a pending trigger on %s", async (path) => {
  let stored = saved;
  const ids: unknown[] = [];
  const updates: Record<string, unknown>[] = [];
  serveSchedule({
    current: () => stored,
    write: (url, body) => {
      if (!url.endsWith("/trigger")) {
        updates.push(body);
        stored = { ...stored, ...body, revision: 4, syncedRevision: 4 };
        return json(stored);
      }
      const { triggerId } = body;
      ids.push(triggerId);
      if (ids.length === 1) throw new TypeError("response lost");
      if (ids.length === 2) {
        stored = { ...saved, cron: "70 34 * * *", revision: 2, syncStatus: "failed", syncErrorCode: "schedule_invalid" };
        return new Response(JSON.stringify({ code: "schedule_pending" }), {
          status: 503, headers: { "content-type": "application/json" },
        });
      }
      return json({ triggerId, scheduleId: saved.id, status: "accepted" });
    },
  });
  openPages(path);
  const start = await screen.findByRole("button", { name: "立即执行" });
  await waitFor(() => expect(start).toBeEnabled());
  fireEvent.click(start);
  await screen.findByText("暂时未能完成操作");
  const confirm = screen.getByRole("button", { name: "确认执行请求" });
  fireEvent.click(confirm);
  const repair = await screen.findByRole("link", { name: "在另一窗口修复安排" });
  expect(repair).toHaveAttribute("href", "/scheduled-tasks/s1");
  expect(repair).toHaveAttribute("target", "_blank");
  expect(screen.getByRole("button", { name: /^(暂停|保存安排)$/ })).toBeDisabled();
  expect(hasRetainedWork()).toBe(true);
  stored = { ...saved, cron: "30 18 * * *", revision: 3, syncedRevision: 3 };
  fireEvent.click(confirm);
  await screen.findByText(/已接受执行请求|已请求执行，打开安排可跟进结果/);
  expect(ids).toEqual([expect.any(String), ids[0], ids[0]]);
  expect(hasRetainedWork()).toBe(false);
  expect(screen.queryByRole("link", { name: "在另一窗口修复安排" })).not.toBeInTheDocument();
  if (path === "/scheduled-tasks") fireEvent.click(screen.getByRole("link", { name: "查看 每天整理" }));
  expect(await screen.findByLabelText("当地时间")).toHaveValue("18:30");
  fireEvent.change(screen.getByLabelText("安排名称"), { target: { value: "只改名称" } });
  fireEvent.click(screen.getByRole("button", { name: "保存安排" }));
  await screen.findByText(/安排已保存/);
  expect(updates).toEqual([expect.objectContaining({ name: "只改名称", cron: "30 18 * * *" })]);
});

it.each(["/scheduled-tasks", "/scheduled-tasks/s1"])("retries only the failed settings read after an accepted trigger on %s", async (path) => {
  const list = path === "/scheduled-tasks";
  let stored = saved;
  const ids: unknown[] = [];
  const edits: Record<string, unknown>[] = [];
  let unavailable = false;
  serveSchedule({
    current: () => list && ids.length
      ? [stored, { ...saved, id: "s2", name: "每周汇总", paused: true }]
      : stored,
    beforeRead: async () => {
      if (unavailable) return new Response(null, { status: 503 });
    },
    write: (url, body) => {
      if (!url.endsWith("/trigger")) {
        edits.push(body);
        stored = { ...stored, ...body, revision: 4, syncedRevision: 4 };
        return json(stored);
      }
      ids.push(body.triggerId);
      if (ids.length === 1) {
        stored = { ...saved, revision: 2, cron: "70 34 * * *", syncStatus: "failed", syncErrorCode: "schedule_invalid" };
        return new Response(JSON.stringify({ code: "schedule_pending" }), {
          status: 503, headers: { "content-type": "application/json" },
        });
      }
      unavailable = true;
      return json({ triggerId: body.triggerId, scheduleId: saved.id, status: "accepted" });
    },
  });
  openPages(path);
  const start = await screen.findByRole("button", { name: "立即执行" });
  await waitFor(() => expect(start).toBeEnabled());
  fireEvent.click(start);
  await screen.findByRole("link", { name: "在另一窗口修复安排" });
  stored = { ...saved, revision: 3, syncedRevision: 3, cron: "30 18 * * *", timeZone: "Europe/Helsinki" };
  fireEvent.click(screen.getByRole("button", { name: "确认执行请求" }));
  await screen.findByText(/已接受执行请求|已请求执行，打开安排可跟进结果/);
  const retry = await screen.findByRole("button", { name: "重试" });
  expect(hasRetainedWork()).toBe(false);
  expect(screen.queryByRole("button", { name: "确认执行请求" })).not.toBeInTheDocument();
  expect(screen.getByText(/尚未读到最新设置/)).toBeVisible();
  const save = screen.getByRole("button", { name: list ? "暂停" : "保存安排" });
  expect(save).toBeDisabled();
  if (list) expect(screen.getByRole("button", { name: "恢复" })).toBeEnabled();
  fireEvent.click(save);
  expect(edits).toHaveLength(0);
  unavailable = false;
  fireEvent.click(retry);
  await waitFor(() => expect(save).toBeEnabled());
  expect(screen.queryByText(/尚未读到最新设置/)).not.toBeInTheDocument();
  if (!list) {
    expect(screen.getByLabelText("当地时间")).toHaveValue("18:30");
    fireEvent.change(screen.getByLabelText("安排名称"), { target: { value: "只改名称" } });
  }
  fireEvent.click(save);
  await screen.findByText(list ? /已暂停未来自动执行/ : /安排已保存/);
  expect(edits).toEqual([expect.objectContaining({
    cron: "30 18 * * *", timeZone: "Europe/Helsinki", paused: list, name: list ? saved.name : "只改名称",
  })]);
  expect(ids).toEqual([expect.any(String), ids[0]]);
});

it.each(["trigger", "pause"])("a late archive check cannot unlock stale settings after a %s", async (command) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let stored = saved;
  let unavailable = false;
  const edits: Record<string, unknown>[] = [];
  const triggers: unknown[] = [];
  serveSchedule({
    current: () => stored,
    beforeRead: async () => { if (unavailable) return new Response(null, { status: 503 }); },
    write: (url, body) => {
      if (url.endsWith("/trigger")) {
        triggers.push(body.triggerId);
        unavailable = true;
        return json({ scheduleId: saved.id, triggerId: body.triggerId, status: "accepted" });
      }
      edits.push(body);
      stored = { ...stored, ...body, revision: stored.revision + 1, syncedRevision: stored.syncedRevision + 1 };
      if (command === "pause" && edits.length === 1) {
        unavailable = true;
        throw new TypeError("Pause response lost");
      }
      return json(stored);
    },
  });
  const serve = fetch;
  let detailReads = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, options: RequestInit) => {
    if (options.method === "GET" && url.endsWith("/schedules/s1")) {
      if (++detailReads === 1) return new Response(JSON.stringify({ code: "schedule_not_found" }), {
        status: 404, headers: { "content-type": "application/json" },
      });
      if (detailReads === 2) { await gate; return json(saved); }
    }
    return serve(url, options);
  }));
  const { router, client } = openPages("/scheduled-tasks/s1", task, 15_000);
  await waitFor(() => expect(detailReads).toBe(2));
  await act(() => router.navigate("/scheduled-tasks"));
  const action = await screen.findByRole("button", { name: command === "trigger" ? "立即执行" : "暂停" });
  if (command === "trigger") stored = { ...saved, revision: 2, syncedRevision: 2, cron: "30 18 * * *" };
  fireEvent.click(action);
  await screen.findByRole("button", { name: "重试" });
  expect(screen.getByRole("button", { name: "暂停" })).toBeDisabled();
  await act(async () => { release(); await gate; });
  await act(() => router.navigate("/scheduled-tasks/s1"));
  await waitFor(() => expect(client.isFetching()).toBe(0));
  const staleSave = screen.queryByRole("button", { name: "保存安排" });
  if (staleSave) expect(staleSave).toBeDisabled();
  const retry = await screen.findByRole("button", { name: "重试" });
  unavailable = false;
  fireEvent.click(retry);
  fireEvent.change(await screen.findByLabelText("安排名称"), { target: { value: "只改名称" } });
  fireEvent.click(screen.getByRole("button", { name: "保存安排" }));
  await screen.findByText(/安排已保存/);
  expect(edits.at(-1)).toMatchObject({
    name: "只改名称", paused: command === "pause", cron: command === "trigger" ? "30 18 * * *" : saved.cron,
  });
  expect(triggers).toHaveLength(command === "trigger" ? 1 : 0);
});

it("does not mistake a delayed creation receipt for a settings read after triggering", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let stored = saved;
  let unavailable = false;
  const edits: Record<string, unknown>[] = [];
  const triggers: unknown[] = [];
  serveSchedule({
    current: () => stored,
    beforeRead: async () => { if (unavailable) return new Response(null, { status: 503 }); },
    write: async (url, body) => {
      if (url.endsWith("/schedules")) {
        const created = { ...saved, ...body, id: String(body.requestId) };
        stored = created;
        await gate;
        return json(created);
      }
      if (url.endsWith("/trigger")) {
        triggers.push(body.triggerId);
        unavailable = true;
        return json({ scheduleId: stored.id, triggerId: body.triggerId, status: "accepted" });
      }
      edits.push(body);
      stored = { ...stored, ...body, revision: 3, syncedRevision: 3 };
      return json(stored);
    },
  });
  const { client } = openPages("/scheduled-tasks/new", task, 15_000);
  await screen.findByLabelText("主题");
  fireEvent.click(screen.getByRole("button", { name: "启用自动执行" }));
  await waitFor(() => expect(stored.id).not.toBe(saved.id));
  fireEvent.click(screen.getByRole("link", { name: "查看此安排的状态" }));
  await screen.findByText("安排已生效");
  stored = { ...stored, revision: 2, syncedRevision: 2, cron: "30 18 * * *" };
  fireEvent.click(screen.getByRole("button", { name: "立即执行" }));
  await screen.findByText("已接受执行请求");
  await screen.findByRole("button", { name: "重试" });
  const save = screen.getByRole("button", { name: "保存安排" });
  expect(save).toBeDisabled();
  release();
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(save).toBeDisabled();
  expect(screen.getByText(/尚未读到最新设置/)).toBeVisible();
  fireEvent.click(save);
  expect(edits).toHaveLength(0);
  unavailable = false;
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await waitFor(() => expect(save).toBeEnabled());
  expect(screen.getByLabelText("当地时间")).toHaveValue("18:30");
  fireEvent.change(screen.getByLabelText("安排名称"), { target: { value: "只改名称" } });
  fireEvent.click(save);
  await screen.findByText(/安排已保存/);
  expect(triggers).toHaveLength(1);
  expect(edits).toEqual([expect.objectContaining({ name: "只改名称", cron: "30 18 * * *" })]);
});

it.each(["list", "detail"])("retires the %s save notice when a later revision replaces it", async (page) => {
  let stored = saved;
  const list = page === "list";
  serveSchedule({
    current: () => [stored, { ...saved, id: "s2", name: "独立安排" }],
    write: (url, body) => {
      if (url.endsWith("/trigger"))
        return json({ scheduleId: "s2", triggerId: body.triggerId, status: "accepted" });
      stored = { ...stored, ...body, revision: 2, syncedRevision: 2 };
      return json(stored);
    },
  });
  const { client } = openPages(list ? "/scheduled-tasks" : "/scheduled-tasks/s1");
  if (!list) fireEvent.change(await screen.findByLabelText("安排名称"), { target: { value: "我的安排" } });
  fireEvent.click((await screen.findAllByRole("button", { name: list ? "暂停" : "保存安排" }))[0]);
  const prior = list ? /已暂停未来自动执行/ : /安排已保存/;
  await screen.findByText(prior);
  stored = { ...saved, name: "另一窗口的新安排", revision: 3, syncedRevision: 3 };
  if (list) {
    fireEvent.click(screen.getAllByRole("button", { name: "立即执行" })[1]);
    await screen.findByRole("link", { name: "查看 另一窗口的新安排" });
    expect(screen.getAllByRole("button", { name: "暂停" })).toHaveLength(2);
    expect(screen.getByText(/已请求执行，打开安排可跟进结果/)).toBeVisible();
  } else {
    await act(() => client.refetchQueries({ queryKey: queryKeys.platform.schedules.detail(saved.id), exact: true }));
    await screen.findByDisplayValue(stored.name);
  }
  expect(screen.queryByText(prior)).not.toBeInTheDocument();
});

it.each(["pause", "trigger"])("retires the prior %s confirmation on a later lost change", async (action) => {
  let stored = saved;
  let calls = 0;
  serveSchedule({
    current: () => stored,
    write: (url, body) => {
      calls++;
      if (url.endsWith("/trigger"))
        return json({ scheduleId: stored.id, triggerId: body.triggerId, status: "accepted" });
      stored = { ...stored, ...body, revision: calls + 1, syncedRevision: calls + 1 };
      if (calls === 2) throw new TypeError("lost response");
      return json(stored);
    },
  });
  const { client } = openPages("/scheduled-tasks");
  const prior = action === "pause" ? /已暂停未来自动执行/ : /已请求执行，打开安排可跟进结果/;
  fireEvent.click(await screen.findByRole("button", { name: action === "pause" ? "暂停" : "立即执行" }));
  await screen.findByText(prior);
  const toggle = screen.getByRole("button", { name: action === "pause" ? "恢复" : "暂停" });
  await waitFor(() => expect(toggle).toBeEnabled());
  fireEvent.click(toggle);
  await screen.findByText("暂时未能完成操作");
  await waitFor(() => expect(client.isFetching()).toBe(0));
  await screen.findByRole("button", { name: action === "pause" ? "暂停" : "恢复" });
  expect(screen.queryByText(prior)).not.toBeInTheDocument();
  expect(stored.paused).toBe(action === "trigger");
  expect(calls).toBe(2);
});

it("reports acceptance without waiting for the settings read or allowing a premature save", async () => {
  let submitted = false;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const write = vi.fn((_url: string, { triggerId }: Record<string, unknown>) => {
    submitted = true;
    return json({ triggerId, scheduleId: saved.id, status: "accepted" });
  });
  serveSchedule({ write, beforeRead: async () => { if (submitted) await gate; } });
  openPages();
  await screen.findByRole("textbox", { name: "主题" });
  const save = screen.getByRole("button", { name: "保存安排" });
  let prematurelyEnabled = false;
  const observer = new MutationObserver(() => {
    if (submitted && !save.hasAttribute("disabled")) prematurelyEnabled = true;
  });
  observer.observe(save, { attributes: true, attributeFilter: ["disabled"] });
  fireEvent.click(screen.getByRole("button", { name: "立即执行" }));
  try {
    await screen.findByText("已接受执行请求");
    expect(screen.queryByText(/执行请求尚未确认/)).not.toBeInTheDocument();
    expect(hasRetainedWork()).toBe(false);
    expect(save).toBeDisabled();
    expect(prematurelyEnabled).toBe(false);
  } finally {
    observer.disconnect();
    release();
  }
  await waitFor(() => expect(save).toBeEnabled());
  expect(write).toHaveBeenCalledOnce();
});

it("ignores an earlier detail GET when a trigger is accepted offline from the list", async () => {
  let stored: typeof saved = { ...saved, cron: "70 34 * * *", revision: 2, syncStatus: "failed", syncErrorCode: "schedule_invalid" };
  const ids: unknown[] = [];
  const edits: Record<string, unknown>[] = [];
  let releaseOld!: () => void;
  const old = new Promise<void>((resolve) => { releaseOld = resolve; });
  let holdOld = false;
  let releaseNew!: () => void;
  const fresh = new Promise<void>((resolve) => { releaseNew = resolve; });
  scheduleTriggerDrafts.set(saved.id, { triggerId: "pending-trigger", inFlight: 0, uncertain: true });
  serveSchedule({
    current: () => stored,
    beforeRead: async () => {
      if (holdOld) await old;
      else if (ids.length) await fresh;
    },
    write: (url, body) => {
      if (url.endsWith("/trigger")) {
        ids.push(body.triggerId);
        onlineManager.setOnline(false);
        return json({ triggerId: body.triggerId, scheduleId: saved.id, status: "accepted" });
      }
      edits.push(body);
      stored = { ...stored, ...body, revision: 4, syncedRevision: 4 };
      return json(stored);
    },
  });
  const { client, router } = openPages("/scheduled-tasks/s1", task, 15_000);
  const detail = { queryKey: queryKeys.platform.schedules.detail(saved.id), exact: true };
  try {
    await screen.findByRole("link", { name: "在另一窗口修复安排" });
    holdOld = true;
    const previous = client.refetchQueries(detail);
    expect(client.isFetching(detail)).toBe(1);
    holdOld = false;
    await act(() => router.navigate("/scheduled-tasks"));
    const confirm = await screen.findByRole("button", { name: "确认执行请求" });
    stored = { ...saved, revision: 3, syncedRevision: 3, cron: "30 18 * * *" };
    fireEvent.click(confirm);
    await screen.findByText("已请求执行，打开安排可跟进结果。");
    expect(client.getQueryState(queryKeys.platform.schedules.list())?.fetchStatus).toBe("paused");
    expect(screen.getByRole("button", { name: "暂停" })).toBeDisabled();
    releaseOld();
    await previous;
    fireEvent.click(screen.getByRole("link", { name: "查看 每天整理" }));
    const save = await screen.findByRole("button", { name: "保存安排" });
    expect(save).toBeDisabled();
    fireEvent.click(save);
    expect(client.isMutating()).toBe(0);
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(client.isFetching(detail)).toBe(1));
    expect(save).toBeDisabled();
    releaseNew();
    await waitFor(() => expect(save).toBeEnabled());
    expect(screen.getByLabelText("当地时间")).toHaveValue("18:30");
    fireEvent.change(screen.getByLabelText("安排名称"), { target: { value: "恢复连接后" } });
    fireEvent.click(save);
    await screen.findByText(/安排已保存/);
    expect(ids).toEqual(["pending-trigger"]);
    expect(edits).toEqual([expect.objectContaining({ name: "恢复连接后", cron: "30 18 * * *" })]);
  } finally {
    releaseOld();
    releaseNew();
    onlineManager.setOnline(true);
  }
});

it("keeps local edits but takes untouched settings from the newest observed revision", async () => {
  let stored = saved;
  const updates: Record<string, unknown>[] = [];
  serveSchedule({
    current: () => stored,
    write: (_url, body) => {
      updates.push(body);
      stored = { ...stored, ...body, revision: 3, syncedRevision: 3 };
      return json(stored);
    },
  });
  const { client, view } = openPages();
  const topic = await screen.findByRole("textbox", { name: "主题" });
  fireEvent.change(topic, { target: { value: "本地主题" } });
  fireEvent.change(screen.getByLabelText("安排名称"), { target: { value: "本地名称" } });
  const repaired = {
    ...saved, revision: 2, syncedRevision: 2, paused: true, cron: "30 18 * * *",
    timeZone: "Europe/Helsinki", catchupWindowSeconds: 100, overlapPolicy: "buffer_one",
    executionOptions: { agentBudgets: { writer: { maxTokens: 700 } } },
  };
  stored = repaired;
  await act(() => client.refetchQueries({ queryKey: queryKeys.platform.schedules.detail(saved.id) }));
  await screen.findByText(/未来自动执行已暂停/);
  expect(screen.getByLabelText("当地时间")).toHaveValue("18:30");
  expect(screen.getByLabelText("时区")).toHaveValue("Europe/Helsinki");
  expect(screen.getByLabelText("安排名称")).toHaveValue("本地名称");
  expect(topic).toHaveValue("本地主题");
  expect(screen.getByText(/有尚未保存的修改/)).toBeVisible();
  view.unmount();
  // An older cached detail must not roll the retained edit back to its first baseline.
  stored = saved;
  openPages();
  expect(await screen.findByRole("textbox", { name: "主题" })).toHaveValue("本地主题");
  expect(screen.getByLabelText("当地时间")).toHaveValue("18:30");
  expect(screen.getByRole("combobox", { name: "自动执行状态" })).toHaveTextContent("暂停自动执行");
  expect(screen.getByRole("button", { name: "立即执行" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "保存安排" }));
  await screen.findByText(/安排已保存/);
  expect(updates).toEqual([expect.objectContaining({
    name: "本地名称", parameters: { topic: "本地主题" }, executionOptions: repaired.executionOptions,
    cron: repaired.cron, timeZone: repaired.timeZone, catchupWindowSeconds: 100, overlapPolicy: "buffer_one", paused: true,
  })]);
});

it.each(["input", "budget", "name", "retained-task"])("keeps inputs and limits with their task when reconciling a different task (%s)", async (edit) => {
  const original = packages().items[0];
  // Both tasks accept the same shape, so validation cannot detect a mixed submission.
  const other = { ...original, key: "review" };
  const revised = { ...original.definition, workflows: {
    ...original.definition.workflows, summarize: { ...original.definition.workflows.collect, name: "汇总资料" },
  } };
  let stored = saved;
  const updates: Record<string, unknown>[] = [];
  serveSchedule({
    catalog: () => json({ items: [{ ...original, definition: revised }, other] }),
    current: () => stored,
    write: (_url, body) => {
      updates.push(body);
      stored = { ...stored, ...body, revision: 3, syncedRevision: 3 };
      return json(stored);
    },
  });
  if (edit === "retained-task") {
    const baseline = { ...saved, overlapPolicy: "skip" as const };
    scheduleDrafts.set(saved.id, { saved: baseline, value: { ...baseline, packageKey: other.key }, creationUncertain: false });
  }
  const { client } = openPages();
  const topic = await screen.findByRole("textbox", { name: "主题" });
  if (edit === "input") fireEvent.change(topic, { target: { value: "本地主题" } });
  if (edit === "budget") {
    fireEvent.click(screen.getByText(/用量与时间限制 ·/));
    fireEvent.click(screen.getByRole("button", { name: "恢复工作流默认设置" }));
  }
  if (edit === "name") fireEvent.change(screen.getByLabelText("安排名称"), { target: { value: "本地名称" } });
  const latest = {
    ...saved, revision: 2, syncedRevision: 2, cron: "30 18 * * *",
    packageKey: edit === "input" || edit === "name" ? other.key : task.packageKey,
    workflowKey: edit === "budget" ? "summarize" : task.workflowKey,
    parameters: { topic: "另一窗口的主题" },
    executionOptions: { agentBudgets: { writer: { maxTokens: 700 } } },
  };
  stored = latest;
  await act(() => client.refetchQueries({ queryKey: queryKeys.platform.schedules.detail(saved.id) }));
  await screen.findByDisplayValue("18:30");
  fireEvent.click(screen.getByRole("button", { name: "保存安排" }));
  await screen.findByText(/安排已保存/);
  const expected = edit === "name" ? {
    ...task, packageKey: latest.packageKey, name: "本地名称", parameters: latest.parameters, executionOptions: latest.executionOptions,
  } : {
    ...task, packageKey: edit === "retained-task" ? other.key : task.packageKey,
    parameters: edit === "input" ? { topic: "本地主题" } : task.parameters,
    executionOptions: edit === "budget" ? { agentBudgets: {} } : task.executionOptions,
  };
  expect(updates).toEqual([expect.objectContaining({ ...expected, cron: latest.cron })]);
});

it.each(["/scheduled-tasks", "/scheduled-tasks/s1"])("unlocks %s after the first request is refused", async (path) => {
  serveSchedule({ write: () => new Response(JSON.stringify({ code: "schedule_invalid" }), {
    status: 422, headers: { "content-type": "application/json" },
  }) });
  openPages(path);
  const start = await screen.findByRole("button", { name: "立即执行" });
  await waitFor(() => expect(start).toBeEnabled());
  fireEvent.click(start);
  await screen.findByText("有些内容需要调整");
  expect(screen.queryByText(/执行请求尚未确认/)).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "立即执行" })).toBeEnabled();
  expect(hasRetainedWork()).toBe(false);
});
