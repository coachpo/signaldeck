import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { ScheduleFireHistory } from "./schedule-fire-history";
import { SchedulePage } from "./schedules";
import { AttentionPage } from "./attention";
afterEach(() => vi.unstubAllGlobals());
it("distinguishes failed launch receipts from linked successful executions", async () => {
  const common = {
    scheduleId: "s1",
    scheduledAt: "2026-09-08T09:00:00Z",
    updatedAt: "2026-09-08T09:00:00Z",
    engineWorkflowId: "schedule-workflow",
  };
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          items: [
            {
              ...common,
              triggerId: "fire-1",
              engineRunId: "engine-1",
              status: "launch_failed",
              runId: null,
              errorCode: "package_not_found",
            },
            {
              ...common,
              triggerId: "fire-2",
              engineRunId: "engine-2",
              status: "succeeded",
              runId: "run-2",
              errorCode: null,
            },
          ],
        }),
        { headers: { "content-type": "application/json" } },
      ),
    ),
  );
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MemoryRouter>
        <ScheduleFireHistory scheduleId="s1" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(await screen.findByText("未能启动")).toBeVisible();
  expect(screen.getByText("尚未生成结果")).toBeVisible();
  expect(screen.getByText(/找不到任务定义/)).toBeVisible();
  expect(screen.queryByText("package_not_found")).not.toBeInTheDocument();
  expect(screen.queryByText("原始错误码")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "查看结果" })).toHaveAttribute(
    "href",
    "/runs/run-2",
  );
  expect(screen.queryByText(/engine-1|fire-1/)).not.toBeInTheDocument();
  expect(screen.queryByText(/engine-2|fire-2/)).not.toBeInTheDocument();
});
it("gives a recovery step for a failed start without pointing to an execution record that does not exist", async () => {
  const fire = {
    scheduleId: "s1", scheduledAt: "2026-09-08T09:00:00Z", updatedAt: "2026-09-08T09:00:00Z",
    engineWorkflowId: "schedule-workflow", status: "launch_failed", runId: null,
  };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ items: [
    { ...fire, triggerId: "fire-1", engineRunId: "engine-1", errorCode: "tool_unavailable" },
    { ...fire, triggerId: "fire-2", engineRunId: "engine-2", errorCode: "launch_reason_not_mapped" },
  ] }), { headers: { "content-type": "application/json" } })));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><ScheduleFireHistory scheduleId="s1" /></MemoryRouter>
    </QueryClientProvider>,
  );
  expect(await screen.findByText(/所需服务尚未登记或启用/)).toBeVisible();
  expect(screen.getByText(/请核对任务配置与服务状态/)).toBeVisible();
  expect(screen.queryByText(/执行过程|tool_unavailable|launch_reason_not_mapped/)).not.toBeInTheDocument();
});
it("leaves a finished run's explanation to its result instead of a generic fire reason", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ items: [{
    scheduleId: "s1", scheduledAt: "2026-09-08T09:00:00Z", updatedAt: "2026-09-08T09:00:00Z",
    engineWorkflowId: "schedule-workflow", engineRunId: "engine-1", triggerId: "fire-1",
    status: "failed", runId: "run-1", errorCode: "workflow_nodes_failed",
  }] }), { headers: { "content-type": "application/json" } })));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><ScheduleFireHistory scheduleId="s1" /></MemoryRouter>
    </QueryClientProvider>,
  );
  expect(await screen.findByRole("link", { name: "查看结果" })).toHaveAttribute("href", "/runs/run-1");
  expect(screen.queryByText(/具体原因未知/)).not.toBeInTheDocument();
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const missing = () => json({ code: "schedule_not_found", message: "Schedule is unavailable" }, 404);
function openHistory(path = "/scheduled-tasks/s1") {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/attention" element={<AttentionPage />} />
          <Route path="/scheduled-tasks/:scheduleId" element={<SchedulePage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

it("follows a failed launch update to read-only history after the schedule is deleted", async () => {
  const requests: string[] = [];
  const fire = {
    scheduleId: "s1", scheduledAt: "2026-09-08T09:00:00Z", updatedAt: "2026-09-08T09:00:00Z",
    triggerId: "fire-1", status: "launch_failed", errorCode: "package_not_found", runId: null,
  };
  vi.stubGlobal("fetch", vi.fn(async (url: string, options: RequestInit) => {
    const path = new URL(url, "http://localhost").pathname;
    requests.push(`${options.method} ${path}`);
    if (path.endsWith("/attention")) return json({ items: [{
      ...fire, id: "update", kind: "fire", title: "整理任务", isRead: false, occurredAt: fire.updatedAt,
    }], total: 1 });
    if (path.endsWith("/schedules/s1")) return missing();
    if (path.endsWith("/schedules/s1/fires")) return json({ items: [
      fire, { ...fire, triggerId: "fire-2", status: "succeeded", runId: "result-2", errorCode: null },
    ] });
    throw new Error(`Unexpected request: ${url}`);
  }));
  openHistory("/attention");
  fireEvent.click(await screen.findByRole("link", { name: "查看安排与失败原因" }));
  await screen.findByText("安排已删除");
  expect(screen.getByText(/找不到任务定义/)).toBeVisible();
  expect(screen.getByRole("link", { name: "查看结果" })).toHaveAttribute("href", "/runs/result-2");
  expect(screen.getByRole("link", { name: "返回自动执行" })).toHaveAttribute("href", "/scheduled-tasks");
  expect(screen.queryByRole("button", { name: /保存安排|立即执行|删除安排|确认执行请求/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "刷新执行记录" }));
  await waitFor(() => expect(requests).toEqual([
    "GET /api/attention", "GET /api/schedules/s1", "GET /api/schedules/s1/fires",
    "GET /api/schedules/s1", "GET /api/schedules/s1/fires",
  ]));
});

it.each(["created", "unavailable"])("checks the configuration once after history becomes visible (%s)", async (mode) => {
  const requests: string[] = [];
  let finish!: () => void;
  vi.stubGlobal("fetch", vi.fn(async (url: string, options: RequestInit) => {
    const path = new URL(url, "http://localhost").pathname;
    requests.push(`${options.method} ${path}`);
    if (path.endsWith("/schedules/s1")) {
      if (requests.length === 1) return missing();
      return new Promise<Response>((resolve) => {
        finish = () => resolve(mode === "unavailable" ? json({ code: "unavailable" }, 503) : json({
          id: "s1", name: "刚保存的安排", packageKey: "reading", workflowKey: "collect", parameters: {},
          cron: "0 9 * * *", timeZone: "UTC", overlapPolicy: "skip", catchupWindowSeconds: 60,
          paused: true, revision: 1, syncedRevision: 1, syncStatus: "synced", syncErrorCode: null,
        }));
      });
    }
    if (path.endsWith("/fires") || path.endsWith("/workflow-packages")) return json({ items: [] });
    if (path.endsWith("/preview")) return json({
      scope: "applied", paused: true, timeZone: "UTC", times: [],
      observedAt: "2026-09-12T08:00:00Z", desiredRevision: 1, syncedRevision: 1,
    });
    throw new Error(`Unexpected request: ${url}`);
  }));
  openHistory();
  await waitFor(() => expect(requests).toEqual([
    "GET /api/schedules/s1", "GET /api/schedules/s1/fires", "GET /api/schedules/s1",
  ]));
  expect(screen.queryByText("安排已删除")).not.toBeInTheDocument();
  finish();
  if (mode === "created")
    expect(await screen.findByRole("textbox", { name: "安排名称" })).toHaveValue("刚保存的安排");
  else {
    expect(await screen.findByText("暂时未能完成操作")).toBeVisible();
    expect(screen.getByRole("button", { name: "重试" })).toBeVisible();
  }
  expect(screen.queryByText("安排已删除")).not.toBeInTheDocument();
  expect(requests.every((request) => request.startsWith("GET "))).toBe(true);
  expect(requests.filter((request) => request.endsWith("/schedules/s1"))).toHaveLength(2);
});

it("does not claim deletion on a history outage and recovers when the retained record is empty", async () => {
  let offline = true;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.endsWith("/schedules/s1")) return missing();
    if (url.endsWith("/schedules/s1/fires")) {
      if (offline) throw new TypeError("offline");
      return json({ items: [] });
    }
    throw new Error(`Unexpected request: ${url}`);
  }));
  openHistory();
  expect(await screen.findByText("暂时未能完成操作")).toBeVisible();
  expect(screen.queryByText("安排已删除")).not.toBeInTheDocument();
  offline = false;
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(await screen.findByText("安排已删除")).toBeVisible();
  expect(screen.getByText("暂无执行记录")).toBeVisible();
});

it("rechecks an unconfirmed creation on retry rather than treating its new history as deletion", async () => {
  let created = false;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.endsWith("/schedules/s1")) return created ? json({
      id: "s1", name: "正在核对的安排", packageKey: "reading", workflowKey: "collect", parameters: {},
      cron: "0 9 * * *", timeZone: "UTC", overlapPolicy: "skip", catchupWindowSeconds: 60,
      paused: true, revision: 1, syncedRevision: 1, syncStatus: "synced", syncErrorCode: null,
    }) : missing();
    if (url.endsWith("/fires")) return created ? json({ items: [] }) : missing();
    if (url.endsWith("/workflow-packages")) return json({ items: [] });
    if (url.endsWith("/preview")) return json({
      scope: "applied", paused: true, timeZone: "UTC", times: [],
      observedAt: "2026-09-12T08:00:00Z", desiredRevision: 1, syncedRevision: 1,
    });
    throw new Error(`Unexpected request: ${url}`);
  }));
  openHistory();
  await screen.findByText("暂时找不到这项内容");
  created = true;
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(await screen.findByRole("textbox", { name: "安排名称" })).toHaveValue("正在核对的安排");
  expect(screen.queryByText("安排已删除")).not.toBeInTheDocument();
});

it.each(["schedule_not_found", "route_not_found"])("distinguishes an unknown schedule from deleted history (%s)", async (code) => {
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    calls.push(new URL(url, "http://localhost").pathname);
    if (url.endsWith("/schedules/s1")) return json({ code, message: "Not found" }, 404);
    return missing();
  }));
  openHistory();
  expect(await screen.findByText("暂时找不到这项内容")).toBeVisible();
  expect(screen.getByRole("button", { name: "重试" })).toBeVisible();
  expect(screen.queryByText("安排已删除")).not.toBeInTheDocument();
  expect(calls).toEqual(code === "schedule_not_found"
    ? ["/api/schedules/s1", "/api/schedules/s1/fires"] : ["/api/schedules/s1"]);
});
