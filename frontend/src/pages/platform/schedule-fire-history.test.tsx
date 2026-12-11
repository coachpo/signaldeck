import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { ScheduleFireHistory } from "./schedule-fire-history";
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
