import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, MemoryRouter, RouterProvider } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { AttentionPage } from "./attention";
function response(value: unknown) { return new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } }); }
afterEach(() => vi.unstubAllGlobals());
it("keeps viewed unknown operations actionable and provides no-Run fire navigation", async () => {
  let read = false;
  const patches: object[] = [];
  const base = { occurredAt: "2026-09-10T09:00:00Z", errorCode: null, errorCategory: null, scheduleId: null, triggerId: null, revision: 0 };
  vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) => {
    const unknown = { ...base, id: "u1", kind: "run", title: "待核实", status: "failed", runId: "r1", hasUnknownEffects: true, isRead: read };
    if (options?.method === "PATCH") { patches.push(JSON.parse(options.body as string)); read = true; return response({ ...unknown, isRead: true, revision: 1 }); }
    return response({ items: [unknown, { ...base, id: "f1", kind: "fire", title: "安排未能启动", status: "launch_failed", runId: null, scheduleId: "s1", triggerId: "fire-1", hasUnknownEffects: false, isRead: false, errorCode: "package_not_found" }], total: 2, limit: 25, offset: 0, snapshotAt: "2026-09-10T10:00:00Z", historyScope: "all_current_records" });
  }));
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}><MemoryRouter><AttentionPage /></MemoryRouter></QueryClientProvider>);
  expect(await screen.findByRole("link", { name: "核实执行过程" })).toHaveAttribute("href", "/runs/r1?tab=evidence");
  expect(screen.getByRole("link", { name: "查看安排与失败原因" })).toHaveAttribute("href", "/scheduled-tasks/s1");
  expect(screen.getByText(/找不到任务定义/)).toBeVisible();
  expect(screen.getByText("执行失败")).toHaveAttribute("data-tone", "danger");
  expect(screen.getByText("未能启动")).toHaveAttribute("data-tone", "danger");
  expect(patches).toEqual([]);
  fireEvent.click(screen.getAllByRole("button", { name: "已查看本次更新" })[0]);
  await waitFor(() => expect(screen.getByText("更新已查看")).toBeVisible());
  expect(screen.getByRole("link", { name: "核实执行过程" })).toBeVisible();
  expect(patches).toEqual([{ expectedRevision: 0, isRead: true }]);
});
it("explains a failed scheduled start without pointing to an execution record", async () => {
  const fire = { occurredAt: "2026-09-10T09:00:00Z", errorCategory: null, kind: "fire", title: "安排未能启动", status: "launch_failed",
    runId: null, scheduleId: "s1", hasUnknownEffects: false, isRead: false, revision: 0 };
  vi.stubGlobal("fetch", vi.fn(async () => response({ items: [
    { ...fire, id: "f1", triggerId: "fire-1", errorCode: "budget_agent_unavailable" },
    { ...fire, id: "f2", triggerId: "fire-2", errorCode: "launch_reason_not_mapped" },
  ], total: 2, limit: 25, offset: 0, snapshotAt: "2026-09-10T10:00:00Z", historyScope: "all_current_records" })));
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><AttentionPage /></MemoryRouter></QueryClientProvider>);
  expect(await screen.findByText(/请恢复工作流默认设置/)).toBeVisible();
  expect(screen.getByText(/请核对任务配置与服务状态/)).toBeVisible();
  expect(screen.queryByText(/执行过程|budget_agent_unavailable|launch_reason_not_mapped/)).not.toBeInTheDocument();
});

it("refreshes the selected view with a new first page without requesting the old snapshot again", async () => {
  const queries: Record<string, string>[] = [];
  const stamp = "2026-09-10T10:00:00Z";
  const first = { view: "all", limit: "25" };
  let latest = "缓存中的更新";
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    expect(options?.method ?? "GET").toBe("GET");
    const query = Object.fromEntries(new URL(url, "http://localhost").searchParams);
    queries.push(query);
    if (!latest) return new Response(null, { status: 503 });
    const title = query.offset ? "第二页的更新" : latest;
    const item = { id: title, kind: "run", title, runId: "r1", status: "succeeded", occurredAt: stamp, revision: 0, isRead: false };
    return response({ items: [item], total: 26, offset: Number(query.offset ?? 0), limit: 25, snapshotAt: stamp });
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 15_000 } } });
  const router = createMemoryRouter([{ path: "/attention", element: <AttentionPage /> }], { initialEntries: ["/attention?view=all"] });
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  await screen.findByText("缓存中的更新");
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  await screen.findByText("第二页的更新");
  latest = "新收到的更新";
  fireEvent.click(screen.getByRole("button", { name: "刷新更新" }));
  await waitFor(() => expect(queries).toHaveLength(3));
  expect(queries).toEqual([first, { ...first, offset: "25", snapshotAt: stamp }, first]);
  expect(await screen.findByText(latest)).toBeVisible();
  expect(router.state.location.search).toBe("?view=all");
  latest = "首页再次刷新";
  fireEvent.click(screen.getByRole("button", { name: "刷新更新" }));
  expect(await screen.findByText(latest)).toBeVisible();
  expect(queries).toHaveLength(4);
  expect(queries[3]).toEqual(first);
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  await screen.findByText("第二页的更新");
  latest = "";
  fireEvent.click(screen.getByRole("button", { name: "刷新更新" }));
  const retry = await screen.findByRole("button", { name: "重试" });
  expect(queries.at(-1)).toEqual(first);
  latest = "重试取得的更新";
  fireEvent.click(retry);
  expect(await screen.findByText(latest)).toBeVisible();
  expect(queries.at(-1)).toEqual(first);
});
