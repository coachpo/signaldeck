import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { hasRetainedWork } from "@/lib/retained-work";
import { ResultMetadataControls } from "./result-metadata";
const initial = { runId: "r1", revision: 0, isFavorite: false, isRead: false, note: "", updatedAt: null };
function response(value: unknown, status = 200) { return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } }); }
function mount(client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } }), runId = "r1") {
  return render(<QueryClientProvider client={client}><ResultMetadataControls runId={runId} /></QueryClientProvider>);
}
const canUnload = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
afterEach(() => vi.unstubAllGlobals());
it("reads without a write and submits only the explicit metadata field", async () => {
  let current = { ...initial };
  const patches: object[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) => {
    if (options?.method === "PATCH") { const patch = JSON.parse(options.body as string); patches.push(patch); current = { ...current, isFavorite: patch.isFavorite, revision: 1 }; }
    return response(current);
  }));
  mount();
  expect(await screen.findByRole("button", { name: "收藏结果" })).toBeEnabled();
  expect(patches).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "收藏结果" }));
  expect(await screen.findByRole("button", { name: "取消收藏" })).toBeEnabled();
  expect(patches).toEqual([{ expectedRevision: 0, isFavorite: true }]);
});
it("retains a conflicting note draft and requires review of the newer version", async () => {
  let current = { ...initial };
  const patches: { expectedRevision: number; note: string }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) => {
    if (options?.method === "PATCH") {
      const patch = JSON.parse(options.body as string); patches.push(patch);
      if (patches.length === 1) { current = { ...current, revision: 1, note: "另一窗口的备注" }; return response({ code: "result_metadata_conflict", message: "changed", details: [] }, 409); }
      current = { ...current, revision: 2, note: patch.note };
    }
    return response(current);
  }));
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "编辑个人备注" }));
  fireEvent.change(screen.getByRole("textbox", { name: "个人备注" }), { target: { value: "我的草稿" } });
  fireEvent.click(screen.getByRole("button", { name: "保存个人备注" }));
  expect(await screen.findByText("保存版本已变化")).toBeVisible();
  expect(screen.getByRole("textbox", { name: "个人备注" })).toHaveValue("我的草稿");
  expect(screen.getByRole("button", { name: "保存个人备注" })).toBeDisabled();
  expect(screen.getByText("最新已保存备注：另一窗口的备注")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "已核对，保留草稿并使用最新版本" }));
  fireEvent.click(screen.getByRole("button", { name: "保存个人备注" }));
  await waitFor(() => expect(patches).toHaveLength(2));
  expect(patches[1]).toEqual({ expectedRevision: 1, note: "我的草稿" });
  await screen.findByRole("button", { name: "编辑个人备注" });
});


it("retains an unsaved note across navigation and warns before refresh without browser persistence", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => response(initial)));
  const first = mount();
  fireEvent.click(await screen.findByRole("button", { name: "编辑个人备注" }));
  expect(canUnload()).toBe(true);
  fireEvent.change(screen.getByRole("textbox", { name: "个人备注" }), { target: { value: "请保留我的备注草稿" } });
  first.unmount();
  expect(canUnload()).toBe(false);
  mount();
  expect(await screen.findByRole("textbox", { name: "个人备注" })).toHaveValue("请保留我的备注草稿");
  const refresh = new Event("beforeunload", { cancelable: true });
  expect(window.dispatchEvent(refresh)).toBe(false);
  expect(JSON.stringify({ ...sessionStorage, ...localStorage })).not.toContain("请保留我的备注草稿");
  fireEvent.click(screen.getByRole("button", { name: "取消编辑" }));
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
});

it("protects only changed notes across results, until the last edit is reverted or discarded", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => response({
    ...initial, runId: url.split("/").at(-2), note: "已保存的备注",
  })));
  const client = new QueryClient();
  async function edit(id: string) {
    const page = mount(client, id);
    fireEvent.click(await screen.findByRole("button", { name: "编辑个人备注" }));
    return page;
  }
  const change = (value: string) => fireEvent.change(screen.getByLabelText("个人备注"), { target: { value } });
  const first = await edit("one");
  expect(canUnload()).toBe(true);
  expect(hasRetainedWork()).toBe(false);
  change("第一个结果的草稿");
  first.unmount();
  const second = await edit("two");
  change("第二个结果的草稿");
  fireEvent.click(screen.getByRole("button", { name: "取消编辑" }));
  second.unmount();
  expect(canUnload()).toBe(false);
  const restored = mount(client, "one");
  expect(await screen.findByLabelText("个人备注")).toHaveValue("第一个结果的草稿");
  change("已保存的备注");
  restored.unmount();
  expect(canUnload()).toBe(true);
  expect(hasRetainedWork()).toBe(false);
});

it.each([false, true])("protects only edits left after a save succeeds off-page (cleared during save: %s)", async (cleared) => {
  const client = new QueryClient();
  let current = { ...initial, runId: "away" };
  let release!: () => void;
  const saved = new Promise<void>((resolve) => { release = resolve; });
  vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) => {
    if (options?.method === "PATCH") {
      await saved;
      current = { ...current, revision: 1, note: "页面关闭前提交" };
    }
    return response(current);
  }));
  const page = mount(client, "away");
  fireEvent.click(await screen.findByRole("button", { name: "编辑个人备注" }));
  fireEvent.change(screen.getByLabelText("个人备注"), { target: { value: "页面关闭前提交" } });
  fireEvent.click(screen.getByRole("button", { name: "保存个人备注" }));
  if (cleared) fireEvent.change(screen.getByLabelText("个人备注"), { target: { value: "" } });
  page.unmount();
  expect(canUnload()).toBe(false);
  release();
  await waitFor(() => expect(client.isMutating()).toBe(0));
  if (cleared) {
    expect(canUnload()).toBe(false);
    mount(client, "away");
    expect(await screen.findByLabelText("个人备注")).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "取消编辑" }));
  }
  expect(canUnload()).toBe(true);
  expect(hasRetainedWork()).toBe(false);
});

it.each([
  { leave: false, outcome: "saved", revision: 1 },
  { leave: true, outcome: "saved", revision: 1 },
  { leave: true, outcome: "other-window", revision: 2 },
  { leave: true, outcome: "failed", revision: 0 },
])("preserves edits made during a save (navigation: $leave, outcome: $outcome)", async ({ leave, outcome, revision }) => {
  const runId = `editing-${leave}-${outcome}`;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let current = { ...initial, runId };
  const patches: { expectedRevision: number; note: string }[] = [];
  let release!: () => void;
  vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) => {
    if (options?.method === "PATCH") {
      const patch = JSON.parse(options.body as string);
      patches.push(patch);
      if (patches.length === 1) {
        await new Promise<void>((resolve) => { release = resolve; });
        if (outcome === "failed") return response({ code: "unavailable", message: "offline", details: [] }, 503);
      }
      const saved = { ...current, revision: current.revision + 1, note: patch.note };
      current = patches.length === 1 && outcome === "other-window" ? { ...saved, revision: 2, note: "另一窗口的新内容" } : saved;
      return response(saved);
    }
    return response(current);
  }));
  let page = mount(client, runId);
  fireEvent.click(await screen.findByRole("button", { name: "编辑个人备注" }));
  const editor = () => screen.getByRole("textbox", { name: "个人备注" });
  const save = () => screen.getByRole("button", { name: "保存个人备注" });
  fireEvent.change(editor(), { target: { value: "已提交的版本" } });
  fireEvent.click(save());
  await waitFor(() => expect(patches).toEqual([{ expectedRevision: 0, note: "已提交的版本" }]));
  if (leave) {
    page.unmount();
    page = mount(client, runId);
    await screen.findByRole("textbox", { name: "个人备注" });
  }
  fireEvent.change(editor(), { target: { value: "继续输入的版本" } });
  expect(save()).toBeDisabled();
  release();
  if (outcome === "failed") await screen.findByText("暂时未能完成操作");
  else await screen.findByText(outcome === "other-window" ? "另一窗口的新内容" : "已提交的版本");
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(editor()).toHaveValue("继续输入的版本");
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);
  page.unmount();
  expect(canUnload()).toBe(false);
  mount(client, runId);
  expect(await screen.findByRole("textbox", { name: "个人备注" })).toHaveValue("继续输入的版本");
  if (outcome === "other-window") {
    expect(save()).toBeDisabled();
    expect(screen.getByText("最新已保存备注：另一窗口的新内容")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "已核对，保留草稿并使用最新版本" }));
  }
  expect(save()).toBeEnabled();
  fireEvent.click(save());
  await screen.findByRole("button", { name: "编辑个人备注" });
  expect(screen.getByText("继续输入的版本")).toBeVisible();
  expect(patches[1]).toEqual({ expectedRevision: revision, note: "继续输入的版本" });
  expect(patches).toHaveLength(2);
  expect(canUnload()).toBe(true);
});

it.each([
  { original: "", leave: true },
  { original: "此前的备注", leave: false },
])("protects a return to the original text after a committed save loses its response (away: $leave)", async ({ original, leave }) => {
  const runId = `lost-note-${leave}`;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let current = { ...initial, runId, note: original };
  const patches: { expectedRevision: number; note: string }[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  vi.stubGlobal("fetch", vi.fn(async (_url: string, options?: RequestInit) => {
    if (options?.method === "PATCH") {
      const patch = JSON.parse(String(options.body));
      patches.push(patch);
      if (patches.length === 1) await gate;
      current = { ...current, revision: current.revision + 1, note: patch.note };
      if (patches.length === 1) {
        if (leave) throw new TypeError("response lost");
        return response({ code: "unavailable", details: [], message: "offline" }, 503);
      }
    }
    return response(current);
  }));
  const page = mount(client, runId);
  fireEvent.click(await screen.findByRole("button", { name: "编辑个人备注" }));
  const change = (value: string) => fireEvent.change(screen.getByLabelText("个人备注"), { target: { value } });
  const save = () => screen.getByRole("button", { name: "保存个人备注" });
  change("已写入但未收到回执");
  fireEvent.click(save());
  await waitFor(() => expect(patches).toHaveLength(1));
  change(original);
  if (leave) page.unmount();
  release();
  await waitFor(() => expect(client.isMutating()).toBe(0));
  if (!leave) {
    await screen.findByText("暂时未能完成操作");
    change("再次编辑");
    change(original);
    page.unmount();
  }
  expect(canUnload()).toBe(false);
  expect(hasRetainedWork()).toBe(true);
  mount(client, runId);
  await screen.findByText("最新已保存备注：已写入但未收到回执");
  expect(screen.getByLabelText("个人备注")).toHaveValue(original);
  expect(save()).toBeDisabled();
  expect(canUnload()).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "已核对，保留草稿并使用最新版本" }));
  expect(canUnload()).toBe(false);
  fireEvent.click(save());
  await screen.findByRole("button", { name: "编辑个人备注" });
  expect(patches).toEqual([
    { expectedRevision: 0, note: "已写入但未收到回执" },
    { expectedRevision: 1, note: original },
  ]);
  expect(current.note).toBe(original);
  expect(hasRetainedWork()).toBe(false);
  expect(canUnload()).toBe(true);
});
