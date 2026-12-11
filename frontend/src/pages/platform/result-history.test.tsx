import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { ResultHistoryPage } from "./result-history";
import { packageFixture, runFixture } from "./fixtures";
function response(value: unknown) { return new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } }); }
afterEach(() => vi.unstubAllGlobals());
it("loads package choices and preserves history context through a personal mark", async () => {
  let favorite = false;
  const patches: object[] = [];
  const queries: string[] = [];
  const metadata = () => ({ runId: "run-1", revision: favorite ? 1 : 0, isFavorite: favorite, isRead: false, note: "", updatedAt: null });
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    if (url.endsWith("/workflow-packages")) return response({ items: [packageFixture] });
    if (options?.method === "PATCH") { patches.push(JSON.parse(options.body as string)); favorite = true; return response(metadata()); }
    queries.push(url);
    return response({ items: [{ ...runFixture, status: "succeeded", title: "已存结果", metadata: metadata() }], total: 60, offset: 25, limit: 25, snapshotAt: "2026-09-10T09:00:00Z" });
  }));
  const router = createMemoryRouter([{ path: "/runs", element: <ResultHistoryPage /> }], { initialEntries: ["/runs?q=资料&offset=25&isRead=false&snapshotAt=2026-09-10T09%3A00%3A00Z"] });
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RouterProvider router={router} /></QueryClientProvider>);
  await screen.findByRole("button", { name: "收藏 已存结果" });
  fireEvent.keyDown(screen.getByRole("combobox", { name: "任务类型" }), { key: "ArrowDown" });
  expect(await screen.findByRole("option", { name: packageFixture.definition.workflows.main.name })).toBeInTheDocument();
  fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
  fireEvent.click(await screen.findByRole("button", { name: "收藏 已存结果" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "取消收藏 已存结果" })).toBeEnabled());
  expect(patches).toEqual([{ expectedRevision: 0, isFavorite: true }]);
  const current = new URLSearchParams(router.state.location.search);
  expect(current.get("offset")).toBe("25");
  expect(current.get("q")).toBe("资料");
  expect(current.get("isRead")).toBe("false");
  expect(queries.length).toBeGreaterThanOrEqual(2);
  fireEvent.keyDown(screen.getByRole("combobox", { name: "收藏筛选" }), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: "已收藏" }));
  await waitFor(() => expect(new URLSearchParams(router.state.location.search).get("isFavorite")).toBe("true"));
  expect(new URLSearchParams(router.state.location.search).has("offset")).toBe(false);
  expect(new URLSearchParams(router.state.location.search).has("snapshotAt")).toBe(false);
  fireEvent.keyDown(screen.getByRole("combobox", { name: "收藏筛选" }), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: "全部收藏状态" }));
  await waitFor(() => expect(new URLSearchParams(router.state.location.search).has("isFavorite")).toBe(false));
});
it("searches once typing pauses, replaces the history entry and keeps rows while loading", async () => {
  const searched: string[] = [];
  let release = () => {};
  const metadata = { runId: "run-1", revision: 0, isFavorite: false, isRead: false, note: "", updatedAt: null };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.endsWith("/workflow-packages")) return response({ items: [packageFixture] });
    const query = new URL(url, "http://localhost").searchParams.get("q") ?? "";
    searched.push(query);
    if (query) await new Promise<void>((resolve) => { release = resolve; });
    return response({ items: [{ ...runFixture, status: "succeeded", title: query ? "季度复盘结果" : "已存结果", metadata }], total: query ? 2 : 1, offset: 0, limit: 25, snapshotAt: "2026-09-10T09:00:00Z" });
  }));
  const router = createMemoryRouter([{ path: "/runs", element: <ResultHistoryPage /> }, { path: "/tasks", element: <p>任务</p> }], { initialEntries: ["/tasks", "/runs"], initialIndex: 1 });
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RouterProvider router={router} /></QueryClientProvider>);
  await screen.findByText("已存结果");
  const box = screen.getByRole("textbox", { name: "搜索全部历史" });
  for (const text of ["季", "季度", "季度复", "季度复盘"]) fireEvent.change(box, { target: { value: text } });
  expect(box).toHaveValue("季度复盘");
  await waitFor(() => expect(new URLSearchParams(router.state.location.search).get("q")).toBe("季度复盘"));
  expect(router.state.historyAction).toBe("REPLACE");
  await waitFor(() => expect(searched).toEqual(["", "季度复盘"]));
  // The previous rows stay readable until the new search answers, marked as being replaced.
  expect(screen.getByText("已存结果")).toBeInTheDocument();
  expect(screen.getByRole("table")).toHaveAttribute("aria-busy", "true");
  expect(screen.getByText("正在查询全部历史")).toHaveAttribute("role", "status");
  expect(screen.queryByText("共 1 条记录")).not.toBeInTheDocument();
  release();
  expect(await screen.findByText("季度复盘结果")).toBeInTheDocument();
  expect(screen.getByText("共 2 条记录")).toBeVisible();
  expect(screen.getByRole("table")).toHaveAttribute("aria-busy", "false");
  fireEvent.click(screen.getByRole("button", { name: "清除筛选" }));
  await waitFor(() => expect(box).toHaveValue(""));
});
const pause = (ms: number) => act(() => new Promise<void>((resolve) => { setTimeout(resolve, ms); }));
const historyMetadata = { runId: "run-1", revision: 0, isFavorite: false, isRead: false, note: "", updatedAt: null };
function openHistory(path: string, titles: (params: Record<string, string>) => string[] | Promise<string[]> = () => ["已存结果"]) {
  const searched: Record<string, string>[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.endsWith("/workflow-packages")) return response({ items: [packageFixture] });
    const params = new URL(url, "http://localhost").searchParams;
    params.delete("limit");
    searched.push(Object.fromEntries(params));
    const items = (await titles(Object.fromEntries(params))).map((title) => ({ ...runFixture, status: "succeeded", title, metadata: historyMetadata }));
    return response({ items, total: items.length, offset: 0, limit: 25, snapshotAt: "2026-09-10T09:00:00Z" });
  }));
  const router = createMemoryRouter([{ path: "/runs", element: <ResultHistoryPage /> }], { initialEntries: [path] });
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RouterProvider router={router} /></QueryClientProvider>);
  const current = () => Object.fromEntries(new URLSearchParams(router.state.location.search));
  return { router, searched, current, box: () => screen.getByRole("textbox", { name: "搜索全部历史" }) };
}
it("applies text typed just before choosing a group together with that group", async () => {
  const { router, searched, current, box } = openHistory("/runs");
  await screen.findByText("已存结果");
  fireEvent.change(box(), { target: { value: "x" } });
  fireEvent.click(screen.getByRole("button", { name: "需要处理" }));
  await pause(400);
  expect(current()).toEqual({ group: "attention", q: "x" });
  expect(router.state.historyAction).toBe("PUSH");
  expect(box()).toHaveValue("x");
  expect(searched).toEqual([{}, { group: "attention", q: "x" }]);
});
it("shows and keeps the earlier search after going back while text is still being typed", async () => {
  const { router, searched, current, box } = openHistory("/runs?q=abc");
  await screen.findByText("已存结果");
  fireEvent.click(screen.getByRole("button", { name: "清除筛选" }));
  await waitFor(() => expect(box()).toHaveValue(""));
  fireEvent.change(box(), { target: { value: "x" } });
  await act(() => router.navigate(-1));
  await pause(400);
  expect(current()).toEqual({ q: "abc" });
  expect(box()).toHaveValue("abc");
  expect(searched).not.toContainEqual({ q: "x" });
});
it("clears text that was not searched yet together with the filters", async () => {
  const { current, box } = openHistory("/runs?status=failed");
  await screen.findByText("已存结果");
  fireEvent.change(box(), { target: { value: "x" } });
  fireEvent.click(screen.getByRole("button", { name: "清除筛选" }));
  await pause(400);
  expect(current()).toEqual({});
  expect(box()).toHaveValue("");
});
it("searches for text composed with an input method only once composition ends", async () => {
  const { searched, current, box } = openHistory("/runs");
  await screen.findByText("已存结果");
  fireEvent.compositionStart(box());
  fireEvent.change(box(), { target: { value: "jidu" } });
  await pause(400);
  expect(current()).toEqual({});
  fireEvent.change(box(), { target: { value: "季度" } });
  fireEvent.compositionEnd(box());
  await waitFor(() => expect(current()).toEqual({ q: "季度" }));
  await waitFor(() => expect(searched).toEqual([{}, { q: "季度" }]));
});
it("shows a search loading instead of the earlier empty result", async () => {
  let release = () => {};
  const { searched, box } = openHistory("/runs?status=failed", async ({ q }) => {
    if (!q) return [];
    await new Promise<void>((resolve) => { release = resolve; });
    return ["季度复盘结果"];
  });
  expect(await screen.findByText("没有符合条件的结果")).toBeVisible();
  fireEvent.change(box(), { target: { value: "季度" } });
  expect(await screen.findByText("正在加载结果…")).toBeVisible();
  expect(screen.queryByText("没有符合条件的结果")).not.toBeInTheDocument();
  await waitFor(() => expect(searched).toContainEqual({ status: "failed", q: "季度" }));
  release();
  expect(await screen.findByText("季度复盘结果")).toBeVisible();
});
it("never replaces a page that is still opening with a search typed just before", async () => {
  let open = () => {};
  const opened = new Promise<void>((resolve) => { open = resolve; });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.endsWith("/workflow-packages")) return response({ items: [packageFixture] });
    return response({ items: [{ ...runFixture, status: "succeeded", title: "已存结果", metadata: historyMetadata }], total: 1, offset: 0, limit: 25, snapshotAt: "2026-09-10T09:00:00Z" });
  }));
  // Pages load their code on first visit, so following a link can take longer than typing pauses.
  const router = createMemoryRouter([
    { path: "/runs", element: <ResultHistoryPage /> },
    { path: "/attention", lazy: async () => { await opened; return { element: <p>执行更新页</p> }; } },
  ], { initialEntries: ["/runs"] });
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RouterProvider router={router} /></QueryClientProvider>);
  await screen.findByText("已存结果");
  fireEvent.change(screen.getByRole("textbox", { name: "搜索全部历史" }), { target: { value: "x" } });
  fireEvent.click(screen.getByRole("link", { name: "执行更新" }));
  await pause(400);
  expect(router.state.location.search).toBe("");
  expect(router.state.navigation.location?.pathname).toBe("/attention");
  open();
  expect(await screen.findByText("执行更新页")).toBeVisible();
  expect(router.state.location.pathname).toBe("/attention");
});
