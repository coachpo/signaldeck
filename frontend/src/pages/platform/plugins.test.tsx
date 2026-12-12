import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { PluginsPage } from "./plugins";
import type { Plugin, PluginRelease } from "@/lib/types/workflow-platform";

const release: PluginRelease = {
  pluginId: "private/service",
  releaseId: "internal-version",
  artifactDigest: "hidden-artifact",
  contractDigest: "hidden-contract",
  endpoint: "http://localhost:8020/mcp/",
  protocolVersion: "2025-11-25",
  configSchema: { type: "object", title: "资料服务" },
  tools: [{
    toolId: "private/service/store",
    ownerPluginId: "private/service",
    inputSchema: { type: "object", title: "保存资料" },
    outputSchema: { type: "object" },
    description: 'Literal text: },"enabled":true,{"release":{',
    effect: "write",
  }],
  supportsOperationQuery: true,
  supportsOperationDeduplication: true,
};
afterEach(() => vi.unstubAllGlobals());

function registrationText(init: RequestInit) {
  const body = init.body;
  if (body instanceof Blob) {
    expect(body.type).toBe("application/json");
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsText(body);
    });
  }
  expect(new Headers(init.headers).get("Content-Type")).toBe("application/json");
  return String(body);
}

function renderPlugins(status = 200, firstReceipt?: Promise<void>) {
  const writes: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (init.method !== "POST") return Response.json({ items: [] });
    expect(url).toMatch(/\/api\/plugins$/);
    writes.push(await registrationText(init));
    if (writes.length === 1) await firstReceipt;
    return Response.json(status === 200 ? {} : { code: "validation_error", message: "private detail" }, { status });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter><PluginsPage /></MemoryRouter></QueryClientProvider>);
  return writes;
}

function selectFile(text: string) { fireEvent.change(screen.getByLabelText("选择安装文件"), { target: { files: [{ name: "service-install.json", text: () => Promise.resolve(text) }] } }); }
const secondFile = JSON.stringify({ ...release, releaseId: "other-version", artifactDigest: "other-artifact", configSchema: { type: "object", title: "另一份服务" } });

it.each([200, 422])("does not apply an earlier registration receipt to a newly selected file (%s)", async (status) => {
  let releaseFirst!: () => void;
  const writes = renderPlugins(status, new Promise<void>((resolve) => { releaseFirst = resolve; }));
  selectFile(JSON.stringify(release));
  const check = "我已核对服务来源和上述读取、保存能力";
  fireEvent.click(await screen.findByLabelText(check));
  fireEvent.click(screen.getByRole("button", { name: "添加服务" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  selectFile(secondFile);
  await screen.findByText("另一份服务");
  releaseFirst();
  await waitFor(() => expect(screen.queryByText("正在添加…")).not.toBeInTheDocument());
  expect(screen.getByText("另一份服务")).toBeVisible();
  expect(screen.queryByText(/已添加。|有些内容需要调整/)).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "添加服务" })).toBeDisabled();
  fireEvent.click(screen.getByLabelText(check));
  fireEvent.click(screen.getByRole("button", { name: "添加服务" }));
  await screen.findByText(status === 200 ? /已添加。/ : "有些内容需要调整");
  expect(writes.map((body) => JSON.parse(body).release.releaseId)).toEqual(["internal-version", "other-version"]);
  if (status !== 200) fireEvent.click(screen.getByRole("button", { name: "放弃本次选择" }));
});

it("keeps the most recent installation choice when the earlier file finishes reading last", async () => {
  const writes = renderPlugins();
  let finish!: (value: string) => void;
  const file = new Promise<string>((resolve) => { finish = resolve; });
  fireEvent.change(screen.getByLabelText("选择安装文件"), { target: { files: [{ name: "first.json", text: () => file }] } });
  selectFile(secondFile);
  await screen.findByText("另一份服务");
  await act(async () => { finish(JSON.stringify(release)); await file; });
  expect(screen.getByText("另一份服务")).toBeVisible();
  expect(writes).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "放弃本次选择" }));
});

it.each(["bare", "wrapped", "carriage-return"])("preserves the reviewed %s release JSON and registers it disabled", async (kind) => {
  const writes = renderPlugins();
  const numeric = '"minimum": 0.0, "maximum": 100000000000000000000001, "multipleOf": 1.20e-6';
  const source = JSON.stringify(release).replace('"title":"保存资料"', `"title":"保存资料","properties":{"weight":{"type":"number",${numeric}}}`)
    .replace(',"tools":', kind === "carriage-return" ? ',\r"tools":' : ',"tools":');
  selectFile(kind === "bare" ? source : `{ "enabled": true, "release": ${source}, "health": {} }`);
  expect(await screen.findByText("资料服务")).toBeVisible();
  expect(screen.getByText("保存资料")).toBeVisible();
  expect(screen.getByText("可保存或修改资料")).toBeVisible();
  expect(screen.getByRole("button", { name: "添加服务" })).toBeDisabled();
  expect(writes).toEqual([]);
  expect(document.body.textContent).not.toMatch(/private\/service|hidden-artifact|internal-version|2025-11-25|supportsOperation/);
  fireEvent.click(screen.getByLabelText("我已核对服务来源和上述读取、保存能力"));
  fireEvent.click(screen.getByRole("button", { name: "添加服务" }));
  expect(await screen.findByRole("status")).toHaveTextContent("已添加");
  expect(writes).toHaveLength(1);
  expect(JSON.parse(writes[0])).toEqual({ release: JSON.parse(source), enabled: false });
  expect(writes[0]).toContain(source);
});
it.each([
  '{"broken":',
  `{"release":${JSON.stringify(release)}, "release":${JSON.stringify(release)}}`,
  JSON.stringify(release).replace('"effect":"write"', '"effect":"read","effec\\u0074":"write"'),
  `${JSON.stringify(release)},"enabled":true`,
  '{"release":[]}',
  JSON.stringify({ ...release, endpoint: "/apps/not-a-service/" }),
  JSON.stringify({ ...release, endpoint: "https://plugin.test/mcp/?query=invalid" }),
])("keeps the previous draft without registering invalid file %#", async (invalid) => {
  const writes = renderPlugins();
  selectFile(JSON.stringify(release));
  expect(await screen.findByText("保存资料")).toBeVisible();
  selectFile(invalid);
  expect(await screen.findByText(/请选择服务提供方导出的完整连接文件/)).toBeVisible();
  expect(screen.getByText("保存资料")).toBeVisible();
  expect(writes).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "放弃本次选择" }));
});
it("keeps the reviewed file when Core rejects a changed declaration", async () => {
  const writes = renderPlugins(422);
  const source = JSON.stringify(release).replace('"effect":"write"', '"effect":"read"');
  selectFile(source);
  fireEvent.click(await screen.findByLabelText("我已核对服务来源和上述读取、保存能力"));
  fireEvent.click(screen.getByRole("button", { name: "添加服务" }));
  expect(await screen.findByText("有些内容需要调整")).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toContain(source);
  expect(screen.getByText("保存资料")).toBeVisible();
  expect(document.body.textContent).not.toMatch(/private detail|已添加。/);
  fireEvent.click(screen.getByRole("button", { name: "放弃本次选择" }));
});

const reviewLabel = "我已核对服务来源和上述读取、保存能力";
function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => { open = resolve; });
  return { wait, open };
}

// PATCH targets the current release by plugin ID, never by the title on the card.
function inventory(initial?: PluginRelease) {
  function installed(value: PluginRelease): Plugin {
    return {
      pluginId: value.pluginId, release: value, enabled: false,
      health: { status: "not_observed", observedAt: null, errorCode: null, runId: null, operationId: null, evidenceId: null },
    };
  }
  const first = gate();
  const writes: string[] = [];
  const state = {
    current: initial && installed(initial),
    failRead: false,
    rejectFirst: false,
    loseReceipt: false,
    holdRead: undefined as ReturnType<typeof gate> | undefined,
  };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (init.method === "GET") {
      const snapshot = state.current;
      const hold = state.holdRead;
      state.holdRead = undefined;
      if (hold) await hold.wait;
      return state.failRead ? new Response(null, { status: 503 }) : Response.json({ items: snapshot ? [snapshot] : [] });
    }
    if (init.method === "POST") {
      expect(url).toMatch(/\/api\/plugins$/);
      const payload = JSON.parse(await registrationText(init));
      expect(payload.enabled).toBe(false);
      writes.push("install:" + payload.release.releaseId);
      if (writes.length === 1) {
        await first.wait;
        if (state.rejectFirst) return Response.json({ code: "validation_error" }, { status: 422 });
      }
      state.current = installed(payload.release);
      if (state.loseReceipt) throw new Error("receipt unavailable");
    } else {
      expect(init.method).toBe("PATCH");
      expect(url).toMatch(/\/api\/plugins\/private\/service$/);
      expect(JSON.parse(String(init.body))).toEqual({ enabled: true });
      writes.push("enable:" + state.current!.release.releaseId);
      if (writes.length === 1) await first.wait;
      state.current = { ...state.current!, enabled: true };
    }
    return Response.json(state.current);
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 15_000 } } });
  const page = (visible: boolean) => <QueryClientProvider client={client}><MemoryRouter>{visible && <PluginsPage />}</MemoryRouter></QueryClientProvider>;
  const view = render(page(true));
  const leave = () => view.rerender(page(false));
  const reopen = () => view.rerender(page(true));
  const reenter = () => { leave(); reopen(); };
  return { first, client, state, writes, leave, reopen, reenter };
}

async function submitFile(text: string, action: string) {
  selectFile(text);
  fireEvent.click(await screen.findByLabelText(reviewLabel));
  const button = screen.getByRole("button", { name: action });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
}

it("protects the pending file away from the editor until it is discarded", async () => {
  const { leave, reopen, writes } = inventory();
  selectFile(JSON.stringify(release));
  await screen.findByText("资料服务");
  leave();
  const canLeave = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  const protectedWhileAway = !canLeave();
  reopen();
  fireEvent.click(await screen.findByRole("button", { name: "放弃本次选择" }));
  leave();
  expect(protectedWhileAway).toBe(true);
  expect(canLeave()).toBe(true);
  expect(writes).toEqual([]);
});

it("keeps a registration exclusive after re-entry while allowing the next file to be reviewed", async () => {
  const { first, writes, reenter, state } = inventory();
  await submitFile(JSON.stringify(release), "添加服务");
  await waitFor(() => expect(writes).toEqual(["install:internal-version"]));
  reenter();
  selectFile(secondFile);
  await screen.findByText("另一份服务");
  fireEvent.click(screen.getByLabelText(reviewLabel));
  const submit = screen.getByRole("button", { name: /添加服务|正在添加…/ });
  expect(submit).toBeDisabled();
  fireEvent.click(submit);
  expect(writes).toHaveLength(1);
  first.open();
  await screen.findByRole("button", { name: "启用 资料服务" });
  expect(screen.getByText("另一份服务")).toBeVisible();
  expect(screen.getByLabelText(reviewLabel)).not.toBeChecked();
  fireEvent.click(screen.getByLabelText(reviewLabel));
  fireEvent.click(screen.getByRole("button", { name: "更新服务" }));
  await screen.findByRole("button", { name: "启用 另一份服务" });
  expect(writes).toEqual(["install:internal-version", "install:other-version"]);
  expect(state.current?.release.artifactDigest).toBe("other-artifact");
});

it("reports a rejected registration on the reopened page and permits a reviewed retry", async () => {
  const { first, writes, reenter, state } = inventory();
  state.rejectFirst = true;
  await submitFile(JSON.stringify(release), "添加服务");
  await waitFor(() => expect(writes).toHaveLength(1));
  reenter();
  first.open();
  await screen.findByText("有些内容需要调整");
  expect(screen.getByText("资料服务")).toBeVisible();
  fireEvent.click(screen.getByLabelText(reviewLabel));
  fireEvent.click(screen.getByRole("button", { name: "添加服务" }));
  await screen.findByRole("button", { name: "启用 资料服务" });
  expect(writes).toEqual(["install:internal-version", "install:internal-version"]);
  expect(screen.queryByText("有些内容需要调整")).toBeNull();
});

it.each([false, true])("blocks activation from an obsolete card until the list is read again (lost response: %s)", async (lost) => {
  const { first, client, state, writes } = inventory(release);
  await screen.findByRole("button", { name: "启用 资料服务" });
  await submitFile(secondFile, "更新服务");
  await waitFor(() => expect(writes).toHaveLength(1));
  state.failRead = true;
  state.loseReceipt = lost;
  first.open();
  await waitFor(() => expect(client.isMutating()).toBe(0));
  const retry = await screen.findByRole("button", { name: "重试" });
  const stale = screen.queryByRole("button", { name: "启用 资料服务" });
  if (stale) {
    expect(stale).toBeDisabled();
    fireEvent.click(stale);
  }
  expect(state.current?.enabled).toBe(false);
  state.failRead = false;
  fireEvent.click(retry);
  const activate = await screen.findByRole("button", { name: "启用 另一份服务" });
  expect(writes).toEqual(["install:other-version"]);
  fireEvent.click(activate);
  await screen.findByRole("button", { name: "停用 另一份服务" });
  expect(writes).toEqual(["install:other-version", "enable:other-version"]);
  if (lost) fireEvent.click(screen.getByRole("button", { name: "放弃本次选择" }));
});

it.each([false, true])("a late pre-installation list cannot authorize the old release (inactive: %s)", async (inactive) => {
  const { first, state, client, writes, leave, reopen } = inventory(release);
  await screen.findByRole("button", { name: "启用 资料服务" });
  await submitFile(secondFile, "更新服务");
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(screen.getByRole("button", { name: "启用 资料服务" })).toBeDisabled();
  const stale = gate();
  state.holdRead = stale;
  const read = client.refetchQueries();
  await waitFor(() => expect(state.holdRead).toBeUndefined());
  leave();
  if (!inactive) reopen();
  first.open();
  await waitFor(() => expect(client.isMutating()).toBe(0));
  await act(async () => { stale.open(); await read; });
  if (inactive) reopen();
  const activate = await screen.findByRole("button", { name: "启用 另一份服务" });
  expect(screen.queryByRole("button", { name: "启用 资料服务" })).toBeNull();
  fireEvent.click(activate);
  await screen.findByRole("button", { name: "停用 另一份服务" });
  expect(writes).toEqual(["install:other-version", "enable:other-version"]);
});

it("waits for activation across page changes before replacing the same plugin", async () => {
  const { first, writes, reenter } = inventory(release);
  fireEvent.click(await screen.findByRole("button", { name: "启用 资料服务" }));
  await waitFor(() => expect(writes).toEqual(["enable:internal-version"]));
  reenter();
  selectFile(secondFile);
  fireEvent.click(await screen.findByLabelText(reviewLabel));
  expect(screen.getByRole("button", { name: "更新服务" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "启用 资料服务" })).toBeDisabled();
  first.open();
  await screen.findByRole("button", { name: "停用 资料服务" });
  await waitFor(() => expect(screen.getByRole("button", { name: "更新服务" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "更新服务" }));
  await screen.findByRole("button", { name: "启用 另一份服务" });
  expect(writes).toEqual(["enable:internal-version", "install:other-version"]);
});
