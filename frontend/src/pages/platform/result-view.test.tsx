import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { queryKeys } from "@/lib/query-keys";
import { RunPage } from "./runs";
import { ResultHistoryPage } from "./result-history";
import { runFixture } from "./fixtures";
import type { RunResult } from "@/lib/types/result";
import { stubInsecureContext } from "@/test/insecure-context";
vi.mock("@/hooks/use-model-usage", () => ({
  useModelUsage: () => ({ run: {}, day: {}, selectedDay: { date: "2026-09-10", timezone: "UTC" } }),
}));
const result: RunResult = {
  runId: "run-1",
  title: "我的研究",
  status: "running",
  contentStatus: "available",
  body: "# 研究正文\n本次结论",
  receipt: null,
  dataTime: "2026-09-08",
  createdAt: "2026-09-08T01:00:00Z",
  finishedAt: null,
  cancelRequestedAt: null,
  origin: { kind: "manual" },
  sources: ["公开资料"],
  missing: ["未取得最新价格"],
  attachments: [],
  unknownEvidenceIds: [],
  freshness: [],
  errorCode: null,
};
const reuse = {
  sourceRunId: "run-1",
  packageKey: "task-form-fixture",
  workflowKey: "capture",
  packageHash: "hash",
  parameters: { title: "原文标题", text: "原始内容" },
  inputSchema: { type: "object" },
};
const preparation = {
  ready: true,
  bindingToken: "binding-1",
  changedBindings: ["notes"],
  previousBindings: { notes: { location: "旧位置" } },
  effectiveSettings: { location: "新位置" },
  requirements: [],
  issues: [],
};
function response(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}
function mount(path = "/runs/run-1", cachedHistory?: unknown, cachedRun?: typeof runFixture) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 15_000 },
      mutations: { retry: false },
    },
  });
  if (cachedRun)
    client.setQueryData(queryKeys.platform.runs.detail(cachedRun.id), cachedRun);
  if (cachedHistory)
    client.setQueryData(
      queryKeys.platform.runs.history({ q: "旧", limit: "25" }),
      cachedHistory,
    );
  const router = createMemoryRouter(
    [
      { path: "/runs/:runId", element: <RunPage /> },
      { path: "/runs", element: <ResultHistoryPage /> },
      { path: "/scheduled-tasks/new", element: <p>新建重复安排</p> },
    ],
    { initialEntries: [path] },
  );
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
function fetcher(overrides: Partial<RunResult> = {}) {
  return vi.fn(async (url: string) =>
    url.endsWith("/metadata")
      ? response({ runId: "run-1", isFavorite: false, isRead: false, note: "", revision: 0 })
      : url.endsWith("/result")
      ? response({ ...result, ...overrides })
      : url.endsWith("/reuse")
        ? response(reuse)
        : url.endsWith("/prepare")
          ? response(preparation)
          : response(runFixture),
  );
}
afterEach(() => { vi.unstubAllGlobals(); sessionStorage.clear(); });
describe("ordinary results", () => {
  it("waits for the original input and supports retry before handing off a repeat schedule", async () => {
    let respond!: (response: Response) => void;
    const first = new Promise<Response>((resolve) => { respond = resolve; });
    const fallback = fetcher({ status: "succeeded" });
    const executionOptions = { agentBudgets: { assistant: { maxTokens: 432 } } };
    let reads = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (!url.endsWith("/reuse")) return fallback(url);
      if (++reads === 1) return first;
      return response({ ...reuse, parameters: null, inputSchema: { type: "null" }, executionOptions });
    }));
    const router = mount();
    await screen.findByRole("heading", { name: "研究正文" });
    expect(screen.queryByRole("link", { name: "设置重复执行" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "设置重复执行" })).toBeDisabled();
    respond(response({ code: "unavailable", details: [], message: "private" }, 503));
    const retry = await screen.findByRole("button", { name: "重试" });
    expect(screen.getByRole("button", { name: "设置重复执行" })).toBeDisabled();
    fireEvent.click(retry);
    fireEvent.click(await screen.findByRole("link", { name: "设置重复执行" }));
    await screen.findByText("新建重复安排");
    expect(router.state.location.state).toEqual({ scheduleInput: {
      packageKey: reuse.packageKey, workflowKey: reuse.workflowKey,
      parameters: null, name: result.title, executionOptions,
    } });
  });

  it("shows a confirmed receipt without exposing its raw service response and retains original input", async () => {
    vi.stubGlobal("fetch", fetcher({ sections: [
      { kind: "markdown", label: "声明正文", value: "# 唯一正文" },
      { kind: "receipt", label: "保存信息", value: { operationId: "receipt-only", contentHash: "opaque-response-hash" } },
    ] }));
    mount();
    expect(await screen.findByRole("heading", { name: "唯一正文" })).toBeVisible();
    expect(screen.getByText("此项保存已确认。")).toBeVisible();
    expect(screen.queryByText("receipt-only")).not.toBeInTheDocument();
    expect(screen.queryByText("opaque-response-hash")).not.toBeInTheDocument();
    expect(screen.getByText("本次输入").closest("details")).not.toHaveAttribute("open");
    fireEvent.click(screen.getByText("本次输入"));
    expect(await screen.findByText("原始内容")).toBeVisible();
  });

  it("reads results inside a shell-owned scroll region that keeps the bottom actions reachable", async () => {
    vi.stubGlobal("fetch", fetcher());
    mount();
    expect(await screen.findByRole("heading", { name: "研究正文" })).toBeVisible();
    const body = screen.getByTestId("workspace-page-shell-body");
    expect(body).toHaveClass("min-h-0", "flex-1", "overflow-auto");
    expect(body).toHaveAttribute("tabindex", "0");
    expect(body).toContainElement(
      screen.getByRole("link", { name: "查看执行过程" }),
    );
  });

  it("explains a model failure while retaining the input-reuse and evidence destinations", async () => {
    vi.stubGlobal("fetch", fetcher({ status: "failed", errorCode: "model_http_error", errorCategory: "quota", missing: [] }));
    mount();
    expect(await screen.findByText(/模型服务额度不足/)).toBeVisible();
    expect(screen.getByRole("link", { name: "保留输入并检查连接" })).toHaveAttribute("href", "/tasks/new?fromRun=run-1");
    expect(screen.getByRole("link", { name: "查看执行过程" })).toHaveAttribute("href", "/runs/run-1?tab=evidence");
  });
  it("shows body, missing information and provenance before technical evidence", async () => {
    vi.stubGlobal("fetch", fetcher());
    mount();
    expect(
      await screen.findByRole("heading", { name: "研究正文" }),
    ).toBeVisible();
    expect(screen.getByText("未取得最新价格")).toBeVisible();
    expect(screen.getByText("公开资料")).toBeVisible();
    expect(
      screen.getByRole("link", { name: "查看执行过程" }),
    ).toHaveAttribute("href", "/runs/run-1?tab=evidence");
    expect(
      screen.queryByRole("tab", { name: "步骤进度" }),
    ).not.toBeInTheDocument();
  });
  it("preserves history filters through evidence selection, technical tabs and return", async () => {
    vi.stubGlobal("fetch", fetcher());
    const history = "q=archive&status=succeeded&offset=25";
    const router = mount(`/runs/run-1?history=${encodeURIComponent(history)}`);
    fireEvent.click(
      await screen.findByRole("link", { name: "查看执行过程" }),
    );
    const evidenceLink = await screen.findByRole("link", {
      name: "Assistant · 已尝试 1 次",
    });
    fireEvent.click(evidenceLink);
    expect(
      new URLSearchParams(router.state.location.search).get("history"),
    ).toBe(history);
    fireEvent.mouseDown(
      screen.getByRole("tab", { name: "本次设置" }),
      { button: 0, ctrlKey: false },
    );
    await waitFor(() =>
      expect(new URLSearchParams(router.state.location.search).get("tab")).toBe(
        "snapshot",
      ),
    );
    fireEvent.click(screen.getByRole("link", { name: "返回结果" }));
    const back = await screen.findByRole("link", { name: "全部结果" });
    expect(back).toHaveAttribute("href", `/runs?${history}`);
  });
  it("does not claim cancellation has stopped execution or unknown writes succeeded", async () => {
    vi.stubGlobal(
      "fetch",
      fetcher({
        cancelRequestedAt: "2026-09-08T01:01:00Z",
        contentStatus: "unknown",
        body: null,
      }),
    );
    mount();
    expect(
      await screen.findByText("已请求取消，正在等待执行停止"),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "取消本次运行" })).toBeDisabled();
    expect(screen.getByText("保存状态待核实")).toBeVisible();
    expect(screen.queryByText("本次运行已取消")).not.toBeInTheDocument();
  });
  it("reviews changed bindings before rerun and retains identity after an uncertain response", async () => {
    const requests: { launchId: string; bindingToken: string }[] = [];
    const fallback = fetcher();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith("/rerun")) {
          requests.push(JSON.parse(init!.body as string));
          return response(
            { code: "unavailable", message: "响应未知", details: [] },
            503,
          );
        }
        return fallback(url);
      }),
    );
    mount();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "再运行一次" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "再运行一次" }));
    expect(
      await screen.findByText(
        "与上次相比，连接或业务范围已变化，请核对后确认开始。",
      ),
    ).toBeVisible();
    expect(requests).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "确认并开始新运行" }));
    await screen.findByText(/上次请求尚未确认/);
    fireEvent.click(screen.getByRole("button", { name: "确认并开始新运行" }));
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[0]).toEqual(requests[1]);
    expect(requests[0].bindingToken).toBe("binding-1");
  });
  it("creates a fresh rerun command after moving to another result", async () => {
    const identities: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith("/rerun")) {
          identities.push(JSON.parse(init!.body as string).launchId);
          return response({
            ...runFixture,
            id: identities.length === 1 ? "run-b" : "run-c",
          });
        }
        if (url.endsWith("/result"))
          return response({
            ...result,
            runId: url.includes("run-b") ? "run-b" : "run-1",
          });
        if (url.endsWith("/reuse")) return response(reuse);
        if (url.endsWith("/prepare")) return response(preparation);
        return response(runFixture);
      }),
    );
    const router = mount();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "再运行一次" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "再运行一次" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "确认并开始新运行" }),
    );
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/runs/run-b"),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "确认并开始新运行" }),
      ).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "再运行一次" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "再运行一次" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "确认并开始新运行" }),
    );
    await waitFor(() => expect(identities).toHaveLength(2));
    expect(identities[0]).not.toBe(identities[1]);
  });
  it("keeps an uncertain rerun identity and binding while visiting its technical evidence", async () => {
    const requests: { launchId: string; bindingToken: string }[] = [];
    const fallback = fetcher({ runId: "rerun-navigation" });
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/rerun")) {
        requests.push(JSON.parse(init!.body as string));
        if (requests.length === 1)
          return response({ code: "unavailable", message: "响应未知", details: [] }, 503);
        return response({ ...runFixture, id: "accepted-rerun" });
      }
      return fallback(url);
    }));
    const router = mount("/runs/rerun-navigation");
    await waitFor(() => expect(screen.getByRole("button", { name: "再运行一次" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "再运行一次" }));
    fireEvent.click(await screen.findByRole("button", { name: "确认并开始新运行" }));
    await screen.findByText(/上次请求尚未确认/);
    fireEvent.click(screen.getByRole("link", { name: "查看执行过程" }));
    fireEvent.click(await screen.findByRole("link", { name: "返回结果" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "再运行一次" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "再运行一次" }));
    fireEvent.click(await screen.findByRole("button", { name: "确认并开始新运行" }));
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1]).toEqual(requests[0]);
    await waitFor(() => expect(router.state.location.pathname).toBe("/runs/accepted-rerun"));
  });
  it("keeps uncertain reads visible and allows rerun without save verification", async () => {
    vi.stubGlobal("fetch", fetcher({ contentStatus: "not_available", body: null, readUnknownEvidenceIds: ["read-op"] }));
    mount();
    expect(await screen.findByText("读取结果未确认")).toBeVisible();
    expect(screen.queryByText("保存状态待核实")).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "再运行一次" }));
    expect(await screen.findByRole("button", { name: "确认并开始新运行" })).toBeEnabled();
    expect(screen.queryByRole("checkbox", { name: "我已核实目标位置与执行过程，确认需要再次执行" })).not.toBeInTheDocument();
  });
  it("requires explicit verification before repeating an unknown write", async () => {
    vi.stubGlobal("fetch", fetcher({ contentStatus: "unknown", body: null }));
    mount();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "再运行一次" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "再运行一次" }));
    const start = await screen.findByRole("button", {
      name: "确认并开始新运行",
    });
    expect(start).toBeDisabled();
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "我已核实目标位置与执行过程，确认需要再次执行",
      }),
    );
    expect(start).toBeEnabled();
  });
  it.each(["result", "detail"])("requires a fresh review when unknown writes change in the %s", async (source) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 15_000 } } });
    const router = createMemoryRouter([{ path: "/runs/:runId", element: <RunPage /> }], {
      initialEntries: ["/runs/run-1"],
    });
    const requests: { launchId: string; bindingToken: string }[] = [];
    const fallback = fetcher();
    const keys = queryKeys.platform.runs;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/runs/run-1")) return response(client.getQueryData(keys.detail("run-1")));
      if (url.endsWith("/result")) return response(client.getQueryData(keys.result("run-1")));
      if (url.endsWith("/rerun")) {
        requests.push(JSON.parse(String(init?.body)));
        return response({ code: "unavailable" }, 503);
      }
      return fallback(url);
    }));
    function update(ids: string[]) {
      const projected = source === "result" ? ids : [];
      const detailed = source === "detail" ? ids : [];
      client.setQueryData(keys.detail("run-1"), {
        ...runFixture, hasUnknownEffects: !!detailed.length,
        evidence: [
          ...runFixture.evidence.slice(0, 2),
          ...detailed.map((id) => ({ ...runFixture.evidence[2], id, operationId: id })),
        ],
      });
      client.setQueryData(keys.result("run-1"), {
        ...result, unknownEvidenceIds: projected, contentStatus: projected.length ? "unknown" : "available",
      });
    }
    update(["first", "second"]);
    render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
    await waitFor(() => expect(screen.getByRole("button", { name: "再运行一次" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "再运行一次" }));
    const start = await screen.findByRole("button", { name: "确认并开始新运行" });
    const review = () => screen.getByRole("checkbox", { name: /我已核实目标位置/ });
    fireEvent.click(review());
    expect(start).toBeEnabled();
    await act(() => update(["second", "first"]));
    expect(review()).toBeChecked();
    await act(() => update(["second", "third"]));
    await waitFor(() => expect(start).toBeDisabled());
    expect(review()).not.toBeChecked();
    fireEvent.click(start);
    expect(requests).toEqual([]);
    fireEvent.click(review());
    await act(() => update([]));
    await waitFor(() => expect(screen.queryByText("保存状态待核实")).not.toBeInTheDocument());
    await act(() => update(["fourth"]));
    await screen.findByText("保存状态待核实");
    expect(review()).not.toBeChecked();
    expect(start).toBeDisabled();
    fireEvent.click(review());
    fireEvent.click(start);
    await screen.findByText("暂时未能完成操作");
    await act(() => update(["fifth"]));
    expect(start).toBeEnabled();
    fireEvent.click(start);
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1]).toEqual(requests[0]);
  });
  it.each(["write", "read"])("uses a newer execution record while preparing a rerun (%s)", async (effect) => {
    let reveal!: () => void;
    const pending = new Promise<void>((resolve) => { reveal = resolve; });
    const requests: string[] = [];
    const fallback = fetcher({
      status: "running", sections: [{ kind: "markdown", label: "声明正文", value: "已确认的部分" }],
    });
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/runs/run-1")) {
        await pending;
        return response({
          ...runFixture, status: "cancelled",
          hasUnknownEffects: effect === "write", hasUnknownResults: effect === "read",
        });
      }
      if (url.endsWith("/rerun")) {
        requests.push(JSON.parse(String(init?.body)).launchId);
        if (requests.length === 1) return response({ code: "unavailable" }, 503);
        return response({ ...runFixture, id: "confirmed-rerun" });
      }
      return fallback(url);
    }));
    const router = mount();
    await waitFor(() => expect(screen.getByRole("button", { name: "再运行一次" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "再运行一次" }));
    const start = await screen.findByRole("button", { name: "确认并开始新运行" });
    reveal();
    await waitFor(() => expect(screen.getByRole("button", { name: "复制所选正文" })).toBeEnabled());
    if (effect === "write") {
      expect(start).toBeDisabled();
      fireEvent.click(start);
      expect(requests).toEqual([]);
      expect(screen.getByText("保存状态待核实")).toBeVisible();
      fireEvent.click(screen.getByRole("checkbox", { name: /我已核实目标位置/ }));
    } else {
      expect(screen.queryByText("保存状态待核实")).not.toBeInTheDocument();
      expect(screen.queryByRole("checkbox", { name: /我已核实目标位置/ })).not.toBeInTheDocument();
    }
    expect(start).toBeEnabled();
    fireEvent.click(start);
    await screen.findByText(/上次请求尚未确认/);
    fireEvent.click(screen.getByRole("button", { name: "确认并开始新运行" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/runs/confirmed-rerun"));
    expect(requests).toEqual([expect.any(String), requests[0]]);
  });
  it("keeps the write warning through a failed recheck and clears it only on a fresh read", async () => {
    let check = 0;
    const copy = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText: copy } });
    const fallback = fetcher({ status: "cancelled", contentStatus: "partial" });
    const fetch = vi.fn(async (url: string) => {
      if (!url.endsWith("/runs/run-1")) return fallback(url);
      if (++check === 2) return response({ code: "unavailable" }, 503);
      return response({ ...runFixture, status: "cancelled", hasUnknownEffects: check === 1 });
    });
    vi.stubGlobal("fetch", fetch);
    mount();
    const recheck = await screen.findByRole("button", { name: "重新核对保存状态" });
    fireEvent.click(screen.getByRole("button", { name: "复制所选正文" }));
    await waitFor(() => expect(copy).toHaveBeenCalledOnce());
    expect(copy.mock.calls[0][0]).toContain("保存状态待核实");
    fireEvent.click(recheck);
    await screen.findByRole("button", { name: "重试" });
    expect(screen.getByText("保存状态待核实")).toBeVisible();
    fireEvent.click(recheck);
    await waitFor(() => expect(screen.queryByText("保存状态待核实")).not.toBeInTheDocument());
    expect(check).toBe(3);
    expect(fetch.mock.calls.some(([url]) => url.endsWith("/rerun"))).toBe(false);
  });
  it("opens only the explicitly projected frozen plugin link", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.endsWith("/result")
          ? response({
              ...result,
              sections: [
                {
                  kind: "link",
                  label: "打开报告",
                  value: { reportId: 7, slug: "report-seven" },
                  href: "https://finance.example/reports?report=report-seven",
                  pluginId: "finance",
                },
              ],
            })
          : url.endsWith("/reuse")
            ? response(reuse)
            : response({
                ...runFixture,
                spec: {
                  ...runFixture.spec,
                  pluginReleases: [
                    {
                      pluginId: "finance",
                      pageUrl: "https://finance.example/reports",
                    },
                  ],
                },
              }),
      ),
    );
    mount();
    expect(
      await screen.findByRole("link", { name: "打开报告" }),
    ).toHaveAttribute(
      "href",
      expect.stringContaining("https://finance.example/reports?report=report-seven"),
    );
  });
  it("recognizes the projected artifact reference and offers a download", async () => {
    vi.stubGlobal(
      "fetch",
      fetcher({
        attachments: [
          {
            kind: "artifact",
            label: "正文附件",
            reference: {
              digest: `sha256:${"a".repeat(64)}`,
              sizeBytes: 24,
              mediaType: "text/plain",
            },
          },
        ],
      }),
    );
    mount();
    expect(
      await screen.findByRole("button", { name: "下载附件（text/plain）" }),
    ).toBeVisible();
  });
  it("reads a large JSON artifact without requiring technical evidence", async () => {
    const fallback = fetcher({
      body: null,
      attachments: [
        {
          kind: "artifact",
          label: "正文附件",
          reference: {
            digest: `sha256:${"a".repeat(64)}`,
            sizeBytes: 100000,
            mediaType: "application/json",
          },
        },
      ],
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.includes("/artifacts/")
          ? new Response(JSON.stringify({ text: "# 完整正文\n附件中的原文" }))
          : fallback(url),
      ),
    );
    mount();
    expect(
      screen.queryByText("尚无可阅读的正文或保存回执"),
    ).not.toBeInTheDocument();
    const read = await screen.findByRole("button", { name: "阅读附件正文" });
    expect(screen.queryByText("# 完整正文 附件中的原文")).not.toBeInTheDocument();
    fireEvent.click(read);
    expect(await screen.findByText("# 完整正文 附件中的原文")).toBeVisible();
  });
  it.each(["node-1", "tool-1"])("points to a confirmed partial attachment instead of an empty result: %s", async (evidenceId) => {
    const run = structuredClone(runFixture);
    run.status = "failed";
    const reference = { $artifact: { digest: `sha256:${"f".repeat(64)}`, sizeBytes: 100000, mediaType: "application/json" } };
    const confirmed = run.evidence.find((item) => item.id === evidenceId)!;
    confirmed.status = "succeeded";
    confirmed.output = reference;
    const fallback = fetcher({
      body: null, status: run.status, sections: [], contentStatus: "partial",
      attachments: [{ kind: "artifact", label: "已完成步骤的附件", nodeId: "answer", evidenceId, reference }],
    });
    const fetch = vi.fn(async (url: string) => {
      if (url.endsWith("/runs/run-1")) return response(run);
      if (url.includes("/artifacts/")) return response({ text: "已确认的局部结果" });
      return fallback(url);
    });
    vi.stubGlobal("fetch", fetch);
    mount();
    const read = await screen.findByRole("button", { name: "阅读附件正文" });
    expect(screen.queryByText("尚无可阅读的正文或保存回执")).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "结果正文" })).toHaveTextContent("附件");
    expect(fetch.mock.calls.some(([url]) => url.includes("/artifacts/"))).toBe(false);
    fireEvent.click(read);
    expect(await screen.findByText("已确认的局部结果")).toBeVisible();
  });
  it.each([
    ["", "unknownEvidenceIds"],
    ["?tab=artifacts", "readUnknownEvidenceIds"],
    ["?tab=evidence&target=tool-1", "unknownEvidenceIds"],
  ])("rechecks the projection when the terminal detail confirms a late attachment on %s", async (tab, key) => {
    const run = structuredClone(runFixture);
    run.status = "failed";
    run.evidence[0].status = run.evidence[1].status = "failed";
    const reference = { $artifact: { digest: `sha256:${"f".repeat(64)}`, sizeBytes: 70000, mediaType: "application/json" } };
    run.evidence[2].status = "succeeded";
    run.evidence[2].output = reference;
    const empty = { ...result, status: "failed", sections: [], body: null, missing: [], sources: [] };
    const projection = vi.fn()
      .mockResolvedValueOnce(response({ ...empty, [key]: ["tool-1"], contentStatus: key === "unknownEvidenceIds" ? "unknown" : "not_available" }))
      .mockResolvedValueOnce(response({ code: "unavailable", details: [], message: "offline" }, 503))
      .mockResolvedValueOnce(response({ ...empty, contentStatus: "partial", attachments: [
        { kind: "artifact", label: "迟到的服务附件", nodeId: "answer", evidenceId: "tool-1", reference },
      ] }));
    const read = vi.fn(async () => response({ text: "已确认的业务资料" }));
    const other = fetcher();
    vi.stubGlobal("fetch", vi.fn(async (url: string, options: RequestInit) => {
      expect(options.method).toBe("GET");
      if (url.endsWith("/result")) return projection();
      if (url.endsWith("/runs/run-1")) return response(run);
      if (url.includes("/artifacts/")) return read();
      return other(url);
    }));
    mount("/runs/run-1" + tab);
    const recheck = await screen.findByRole("button", { name: "重新核对结果" });
    expect(screen.queryByText(/尚无可阅读的正文|本次没有单独的附件/)).not.toBeInTheDocument();
    expect(screen.queryAllByText(/尚无可复制或导出|已选 0 \/ 0 项/)).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "阅读附件正文" })).not.toBeInTheDocument();
    fireEvent.click(recheck);
    const retry = await screen.findByRole("button", { name: "重试" });
    expect(screen.queryByText(/尚无可阅读的正文|本次没有单独的附件/)).not.toBeInTheDocument();
    expect(read).not.toHaveBeenCalled();
    fireEvent.click(retry);
    if (tab.includes("evidence")) fireEvent.click(await screen.findByRole("link", { name: /查看.*的附件/ }));
    const open = await screen.findByRole("button", { name: "阅读附件正文" });
    expect(projection).toHaveBeenCalledTimes(3);
    if (!tab) expect(screen.getByText(/已选 0 \/ 1 项/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "重新核对结果" })).not.toBeInTheDocument();
    expect(read).not.toHaveBeenCalled();
    fireEvent.click(open);
    expect(await screen.findByText("已确认的业务资料")).toBeVisible();
    expect(read).toHaveBeenCalledOnce();
  });
  it("waits for terminal evidence and retries a failed detail read before declaring a result empty", async () => {
    const run = structuredClone(runFixture);
    run.status = "failed";
    run.evidence[2].status = "succeeded";
    const fallback = fetcher({ status: "failed", contentStatus: "unknown", body: null, unknownEvidenceIds: ["tool-1"] });
    const details = vi.fn()
      .mockResolvedValueOnce(response({ code: "unavailable", details: [], message: "offline" }, 503))
      .mockResolvedValueOnce(response(run));
    vi.stubGlobal("fetch", vi.fn((url: string) => url.endsWith("/runs/run-1") ? details() : fallback(url)));
    mount();
    const retry = await screen.findByRole("button", { name: "重试" });
    expect(screen.queryAllByText(/尚无可阅读的正文|尚无可复制或导出|已选 0 \/ 0 项/)).toHaveLength(0);
    fireEvent.click(retry);
    expect(await screen.findByRole("button", { name: "重新核对结果" })).toBeVisible();
    expect(details).toHaveBeenCalledTimes(2);
  });
  it("does not mistake a network attempt for a resolved operation", async () => {
    const run = structuredClone(runFixture);
    run.status = "failed";
    run.evidence.push({ ...run.evidence[2], id: "attempt", kind: "attempt", status: "succeeded" });
    const fallback = fetcher({ status: "failed", contentStatus: "unknown", body: null, unknownEvidenceIds: ["tool-1"] });
    vi.stubGlobal("fetch", vi.fn((url: string) => url.endsWith("/runs/run-1") ? response(run) : fallback(url)));
    mount("/runs/run-1", undefined, run);
    expect(await screen.findByText("保存状态待核实")).toBeVisible();
    expect(screen.queryByRole("button", { name: "重新核对结果" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "阅读附件正文" })).not.toBeInTheDocument();
  });
  it("rechecks a late tool confirmation against a cached terminal run before reading the attachment", async () => {
    const cached = structuredClone(runFixture);
    cached.status = "failed";
    cached.evidence[2].status = "unknown";
    const reference = { $artifact: { digest: `sha256:${"f".repeat(64)}`, sizeBytes: 100000, mediaType: "application/json" } };
    const confirmed = structuredClone(cached);
    confirmed.evidence[2].status = "succeeded";
    confirmed.evidence[2].output = reference;
    const fallback = fetcher({
      body: null, status: "failed", sections: [], contentStatus: "partial",
      attachments: [{ kind: "artifact", label: "迟到的服务附件", nodeId: "answer", evidenceId: "tool-1", reference }],
    });
    const details = vi.fn()
      .mockResolvedValueOnce(response({ code: "unavailable", details: [], message: "offline" }, 503))
      .mockResolvedValueOnce(response(confirmed));
    const read = vi.fn(async () => response({ text: "已核实的服务结果" }));
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("/runs/run-1")) return details();
      if (url.includes("/artifacts/")) return read();
      return fallback(url);
    }));
    mount("/runs/run-1", undefined, cached);
    await screen.findByText("迟到的服务附件");
    expect(details).not.toHaveBeenCalled();
    expect(screen.queryByText("尚无可阅读的正文或保存回执")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "阅读附件正文" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重新核对附件来源" }));
    const retry = await screen.findByRole("button", { name: "重试" });
    expect(screen.queryByText("尚无可阅读的正文或保存回执")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "阅读附件正文" })).not.toBeInTheDocument();
    fireEvent.click(retry);
    const open = await screen.findByRole("button", { name: "阅读附件正文" });
    expect(details).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("region", { name: "结果正文" })).toHaveTextContent("附件");
    expect(read).not.toHaveBeenCalled();
    fireEvent.click(open);
    expect(await screen.findByText("已核实的服务结果")).toBeVisible();
    expect(read).toHaveBeenCalledOnce();
  });
  it("does not advertise a raw tool attachment as the declared body", async () => {
    const run = structuredClone(runFixture);
    run.status = "cancelled";
    run.spec.definition.workflows.main.presentation = { version: "signaldeck.presentation/1", sections: [] };
    const reference = { $artifact: { digest: `sha256:${"f".repeat(64)}`, sizeBytes: 100000, mediaType: "application/json" } };
    run.evidence[2].status = "succeeded";
    run.evidence[2].output = reference;
    const fallback = fetcher({
      body: null, status: run.status, sections: [], contentStatus: "partial",
      attachments: [{ kind: "artifact", label: "服务附件", nodeId: "answer", evidenceId: "tool-1", reference }],
    });
    vi.stubGlobal("fetch", vi.fn((url: string) => url.endsWith("/runs/run-1") ? response(run) : fallback(url)));
    mount();
    expect(await screen.findByRole("button", { name: "下载原始附件" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "结果正文" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "阅读附件正文" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "重新核对附件来源" })).not.toBeInTheDocument();
  });
  it("refreshes from the first page with a new snapshot while retaining filters", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/workflow-packages")) return response([]);
        urls.push(url);
        return response({
          items: [{ ...runFixture, title: "旧结果", hasUnknownEffects: true }],
          total: 60,
          limit: 25,
          offset: 25,
          snapshotAt: "2026-09-08T01:00:00Z",
        });
      }),
    );
    mount("/runs?q=旧&offset=25&snapshotAt=2026-09-08T01%3A00%3A00Z", {
      items: [{ ...runFixture, title: "缓存首屏" }],
      total: 59,
      offset: 0,
      limit: 25,
      snapshotAt: "2026-09-08T00:00:00Z",
    });
    expect(await screen.findByText("保存状态待核实")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() => expect(urls).toHaveLength(2));
    const query = new URL(urls[1], "http://localhost").searchParams;
    expect(query.get("q")).toBe("旧");
    expect(query.has("offset")).toBe(false);
    expect(query.has("snapshotAt")).toBe(false);
  });
  it("keeps server filters and snapshot watermark when paging", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/workflow-packages")) return response([]);
        urls.push(url);
        return response({
          items: [{ ...runFixture, title: "旧结果" }],
          total: 60,
          limit: 25,
          offset: 0,
          snapshotAt: "2026-09-08T01:00:00Z",
        });
      }),
    );
    mount("/runs?q=旧&status=succeeded");
    expect(await screen.findByText("旧结果")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    await waitFor(() => expect(urls.length).toBe(2));
    const query = new URL(urls[1], "http://localhost").searchParams;
    expect(query.get("q")).toBe("旧");
    expect(query.get("status")).toBe("succeeded");
    expect(query.get("offset")).toBe("25");
    expect(query.get("snapshotAt")).toBe("2026-09-08T01:00:00Z");
  });
});


it("shows the planned time of a scheduled result in local time", async () => {
  const scheduledAt = "2026-09-08T09:00:00Z";
  vi.stubGlobal("fetch", fetcher({ origin: { kind: "schedule", scheduleId: "s1", triggerId: "t1", scheduledAt } }));
  mount();
  expect(await screen.findByText(`计划时间：${new Date(scheduledAt).toLocaleString()}`)).toBeVisible();
  expect(screen.queryByText(new RegExp(scheduledAt))).not.toBeInTheDocument();
});

it("keeps cancelled work distinct from failure and describes input reuse", async () => {
  vi.stubGlobal("fetch", fetcher({ status: "cancelled", origin: { kind: "reuse" }, cancelRequestedAt: "2026-09-08T01:01:00Z", errorCode: "run_cancelled", contentStatus: "unknown" }));
  mount();
  expect(await screen.findByText("本次运行已取消")).toBeVisible();
  expect(screen.getByText(/调整后开始/)).toBeVisible();
  expect(screen.getByText("保存状态待核实")).toBeVisible();
  expect(screen.queryByText(/具体原因未知|undefined|run_cancelled/)).not.toBeInTheDocument();
});

it("recovers an uncertain rerun after refresh without persisting input or connection settings", async () => {
  const requests: { launchId: string; bindingToken: string }[] = [];
  const fallback = fetcher();
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/rerun")) {
      requests.push(JSON.parse(init!.body as string));
      return requests.length === 1 ? response({ code: "unavailable", message: "unknown", details: [] }, 503) : response({ ...runFixture, id: "accepted-after-refresh" });
    }
    return fallback(url);
  }));
  mount();
  await waitFor(() => expect(screen.getByRole("button", { name: "再运行一次" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "再运行一次" }));
  fireEvent.click(await screen.findByRole("button", { name: "确认并开始新运行" }));
  await waitFor(() => expect(requests).toHaveLength(1));
  await screen.findByText(/上次请求尚未确认/);
  const retained = sessionStorage.getItem("signaldeck:pending-rerun:run-1")!;
  expect(retained).toContain("binding-1");
  expect(retained).not.toMatch(/原始内容|旧位置|新位置|effectiveSettings|previousBindings|requirements|parameters/);
  cleanup();
  const router = mount();
  fireEvent.click(await screen.findByRole("button", { name: "确认并开始新运行" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/runs/accepted-after-refresh"));
  expect(requests[1]).toEqual(requests[0]);
  expect(sessionStorage.getItem("signaldeck:pending-rerun:run-1")).toBeNull();
});

describe("rerun receipts across navigation", () => {
  const key = "signaldeck:pending-rerun:run-1";
  async function submit() {
    const prepare = await screen.findByRole("button", { name: "再运行一次" });
    await waitFor(() => expect(prepare).toBeEnabled());
    fireEvent.click(prepare);
    fireEvent.click(await screen.findByRole("button", { name: "确认并开始新运行" }));
  }
  async function leaveAndReturn() {
    fireEvent.click(screen.getByRole("link", { name: "查看执行过程" }));
    fireEvent.click(await screen.findByRole("link", { name: "返回结果" }));
    await screen.findByRole("heading", { name: "研究正文" });
  }
  it("protects the pending rerun away from the editor when session storage refuses it", async () => {
    vi.stubGlobal("sessionStorage", {
      getItem: () => null,
      setItem: () => { throw new DOMException("Unavailable", "QuotaExceededError"); },
    });
    const calls: object[] = [];
    const fallback = fetcher({ status: "succeeded" });
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (!url.endsWith("/rerun")) return fallback(url);
      calls.push(JSON.parse(String(init?.body)));
      if (calls.length === 1) throw new TypeError("receipt lost");
      return response({ ...runFixture, id: "recovered" });
    }));
    const router = mount();
    await submit();
    await screen.findByText(/上次请求尚未确认/);
    fireEvent.click(screen.getByRole("link", { name: "查看执行过程" }));
    const back = await screen.findByRole("link", { name: "返回结果" });
    const canLeave = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    const protectedWhileAway = !canLeave();
    fireEvent.click(back);
    fireEvent.click(await screen.findByRole("button", { name: "确认并开始新运行" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/runs/recovered"));
    expect(calls).toEqual([calls[0], calls[0]]);
    expect(protectedWhileAway).toBe(true);
    expect(canLeave()).toBe(true);
  });
  async function begin(lostResponse = 3, retry?: Promise<Response>) {
    const requests: { launchId: string; bindingToken: string }[] = [];
    let release!: (response: Response) => void;
    const first = new Promise<Response>((resolve) => { release = resolve; });
    let openHistory!: () => void;
    const history = new Promise<void>((resolve) => { openHistory = resolve; });
    const fallback = fetcher({ status: "succeeded" });
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/rerun")) {
        requests.push(JSON.parse(String(init?.body)));
        if (requests.length === 1) return first;
        if (requests.length === 2 && retry) return retry;
        if (requests.length === lostResponse) throw new TypeError("response lost");
        const same = requests.at(-1)?.launchId === requests[0].launchId;
        return response({ ...runFixture, id: same ? "accepted-a" : "accepted-b" });
      }
      if (url.endsWith("/prepare")) return response({ ...preparation, bindingToken: requests.length ? "binding-2" : "binding-1" });
      if (url.endsWith("/accepted-a/result")) return response({ ...result, runId: "accepted-a", status: "succeeded", title: "首次重跑结果" });
      return fallback(url);
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 15_000 } } });
    const router = createMemoryRouter([
      { path: "/runs/:runId", element: <RunPage /> },
      { path: "/runs", loader: async () => { await history; return null; }, element: <p>结果列表</p> },
    ], { initialEntries: ["/runs/run-1"] });
    render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
    await submit();
    await waitFor(() => expect(requests).toHaveLength(1));
    async function settle(accepted: boolean | Response, remaining = 0) {
      release(accepted instanceof Response ? accepted : accepted
        ? response({ ...runFixture, id: "accepted-a" })
        : response({ code: "binding_changed", details: [], message: "changed" }, 409));
      await waitFor(() => expect(client.isMutating()).toBe(remaining));
    }
    return { router, requests, settle, openHistory, client };
  }

  it.each([true, false])("preserves a newer uncertain retry after the first command settles late (accepted: %s)", async (accepted) => {
    const { router, requests, settle } = await begin();
    await leaveAndReturn();
    fireEvent.click(await screen.findByRole("button", { name: "确认并开始新运行" }));
    await screen.findByText("首次重跑结果");
    expect(requests[1]).toEqual(requests[0]);
    await act(() => router.navigate(-1));
    await submit();
    await screen.findByText("暂时未能完成操作");
    expect(requests[2].launchId).not.toBe(requests[0].launchId);
    expect(requests[2].bindingToken).toBe("binding-2");
    await settle(accepted);
    expect(router.state.location.pathname).toBe("/runs/run-1");
    expect(JSON.parse(sessionStorage.getItem(key)!)).toMatchObject(requests[2]);
    expect(screen.queryByRole("link", { name: "查看已确认的重跑结果" })).not.toBeInTheDocument();
    await leaveAndReturn();
    fireEvent.click(await screen.findByRole("button", { name: "确认并开始新运行" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/runs/accepted-b"));
    expect(requests).toEqual([requests[0], requests[0], requests[2], requests[2]]);
    expect(sessionStorage.getItem(key)).toBeNull();
  });

  it("does not interrupt a navigation still opening the history list", async () => {
    const { router, requests, settle, openHistory } = await begin();
    fireEvent.click(screen.getByRole("link", { name: "全部结果" }));
    await waitFor(() => expect(router.state.navigation.location?.pathname).toBe("/runs"));
    await settle(true);
    expect(router.state.navigation.location?.pathname).toBe("/runs");
    openHistory();
    expect(await screen.findByText("结果列表")).toBeVisible();
    expect(requests).toHaveLength(1);
    expect(sessionStorage.getItem(key)).toBeNull();
  });

  it("keeps the identity of a lost retry when an earlier attempt is refused", async () => {
    const { router, requests, settle } = await begin(2);
    await leaveAndReturn();
    fireEvent.click(await screen.findByRole("button", { name: "确认并开始新运行" }));
    await screen.findByText("暂时未能完成操作");
    await settle(false);
    expect(JSON.parse(sessionStorage.getItem(key)!)).toMatchObject(requests[0]);
    expect(screen.queryByRole("link", { name: "查看已确认的重跑结果" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "确认并开始新运行" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/runs/accepted-a"));
    expect(requests).toEqual([requests[0], requests[0], requests[0]]);
  });

  it.each(["accepted", "unavailable", "refused"])("waits for the original request when its retry is refused first (%s)", async (outcome) => {
    const refused = response({ code: "binding_changed", details: [], message: "changed" }, 409);
    const { router, requests, settle } = await begin(0, Promise.resolve(refused));
    await leaveAndReturn();
    fireEvent.click(await screen.findByRole("button", { name: "确认并开始新运行" }));
    await screen.findByText("本次设置已变化");
    expect(requests).toEqual([requests[0], requests[0]]);
    expect(JSON.parse(sessionStorage.getItem(key)!)).toMatchObject(requests[0]);
    expect(screen.getByText(/上次请求尚未确认/)).toBeVisible();
    await settle(outcome === "unavailable" ? new Response(null, { status: 503 }) : outcome === "accepted");
    expect(router.state.location.pathname).toBe("/runs/run-1");
    if (outcome === "accepted") {
      expect(sessionStorage.getItem(key)).toBeNull();
      expect(screen.queryByText(/本次设置已变化|上次请求尚未确认/)).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("link", { name: "查看已确认的重跑结果" }));
      await screen.findByText("首次重跑结果");
      expect(requests).toHaveLength(2);
    } else if (outcome === "unavailable") {
      expect(JSON.parse(sessionStorage.getItem(key)!)).toMatchObject(requests[0]);
      await leaveAndReturn();
      fireEvent.click(await screen.findByRole("button", { name: "确认并开始新运行" }));
      await screen.findByText("首次重跑结果");
      expect(requests).toEqual([requests[0], requests[0], requests[0]]);
    } else {
      expect(sessionStorage.getItem(key)).toBeNull();
      expect(screen.queryByText(/上次请求尚未确认/)).not.toBeInTheDocument();
      await submit();
      await waitFor(() => expect(router.state.location.pathname).toBe("/runs/accepted-b"));
      expect(requests[2].launchId).not.toBe(requests[0].launchId);
      expect(requests[2].bindingToken).toBe("binding-2");
    }
    expect(sessionStorage.getItem(key)).toBeNull();
  });

  it.each([true, false])("links the confirmed run instead of reporting a lost retry as a failure (receipt first: %s)", async (receiptFirst) => {
    let lose!: () => void;
    const retry = new Promise<Response>((_, reject) => { lose = () => reject(new TypeError("response lost")); });
    const { router, requests, settle, client } = await begin(3, retry);
    await leaveAndReturn();
    fireEvent.click(await screen.findByRole("button", { name: "确认并开始新运行" }));
    await waitFor(() => expect(requests).toEqual([requests[0], requests[0]]));
    if (receiptFirst) await settle(true, 1);
    lose();
    if (!receiptFirst) {
      await screen.findByText("暂时未能完成操作");
      await settle(true);
    }
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(router.state.location.pathname).toBe("/runs/run-1");
    expect(sessionStorage.getItem(key)).toBeNull();
    expect(screen.queryByText(/上次请求尚未确认|暂时未能完成操作/)).not.toBeInTheDocument();
    const link = screen.getByRole("link", { name: "查看已确认的重跑结果" });
    expect(link).toHaveAttribute("href", "/runs/accepted-a");
    fireEvent.click(link);
    await screen.findByText("首次重跑结果");
    expect(requests).toHaveLength(2);
  });

  it("allows the current retry to open its own receipt even if the earlier response arrived first", async () => {
    let confirm!: (response: Response) => void;
    const retry = new Promise<Response>((resolve) => { confirm = resolve; });
    const { router, requests, settle } = await begin(3, retry);
    await leaveAndReturn();
    fireEvent.click(await screen.findByRole("button", { name: "确认并开始新运行" }));
    await waitFor(() => expect(requests).toEqual([requests[0], requests[0]]));
    await settle(true, 1);
    expect(router.state.location.pathname).toBe("/runs/run-1");
    confirm(response({ ...runFixture, id: "accepted-a" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/runs/accepted-a"));
    expect(sessionStorage.getItem(key)).toBeNull();
  });

  it("requires a run receipt before retiring an uncertain command", async () => {
    const requests: object[] = [];
    const fallback = fetcher({ status: "succeeded" });
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (!url.endsWith("/rerun")) return fallback(url);
      requests.push(JSON.parse(String(init?.body)));
      return requests.length === 1 ? new Response(null, { status: 201 }) : response({ ...runFixture, id: "acknowledged" });
    }));
    const router = mount();
    await submit();
    await screen.findByText("暂时未能完成操作");
    expect(router.state.location.pathname).toBe("/runs/run-1");
    expect(JSON.parse(sessionStorage.getItem(key)!)).toMatchObject(requests[0]);
    fireEvent.click(screen.getByRole("button", { name: "确认并开始新运行" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/runs/acknowledged"));
    expect(requests).toEqual([requests[0], requests[0]]);
  });

  it.each([true, false])("retires the settled command in a reopened result without redirecting it (accepted: %s)", async (accepted) => {
    const { router, requests, settle } = await begin();
    await leaveAndReturn();
    await screen.findByText(/上次请求尚未确认/);
    await settle(accepted);
    expect(router.state.location.pathname).toBe("/runs/run-1");
    expect(screen.queryByText(/上次请求尚未确认/)).not.toBeInTheDocument();
    expect(sessionStorage.getItem(key)).toBeNull();
    await submit();
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1].launchId).not.toBe(requests[0].launchId);
    expect(requests[1].bindingToken).toBe("binding-2");
  });
});

it("opens a result over plain HTTP and starts a rerun with a generated identity", async () => {
  stubInsecureContext();
  const identities: string[] = [];
  const fallback = fetcher();
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/rerun")) {
      identities.push(JSON.parse(init!.body as string).launchId);
      return response({ ...runFixture, id: "rerun-over-http" });
    }
    return fallback(url);
  }));
  const router = mount();
  expect(await screen.findByRole("heading", { name: "研究正文" })).toBeVisible();
  await waitFor(() => expect(screen.getByRole("button", { name: "再运行一次" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "再运行一次" }));
  fireEvent.click(await screen.findByRole("button", { name: "确认并开始新运行" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/runs/rerun-over-http"));
  expect(identities).toEqual([expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)]);
});
