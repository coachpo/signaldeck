import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { stubInsecureContext } from "@/test/insecure-context";
import { hasRetainedWork } from "@/lib/retained-work";
import { queryKeys } from "@/lib/query-keys";
import { SchedulePage } from "./schedules";
import { scheduleCreationDrafts, scheduleDrafts, scheduleTriggerDrafts } from "./schedule-drafts";
afterEach(() => { vi.unstubAllGlobals(); scheduleCreationDrafts.clear(); scheduleDrafts.clear(); scheduleTriggerDrafts.clear(); });
const packages = {
  items: [
    {
      key: "task-form-fixture",
      name: "Notes",
      definition: {
        agents: { writer: { name: "写作助手", inputSchema: {}, outputSchema: {}, strategy: { kind: "model", modelRef: "model", prompt: "write" } } },
        workflows: {
          capture: {
            name: "Capture",
            nodes: { write: { uses: "writer", inputMapping: {} } },
            inputSchema: {
              type: "object",
              properties: {
                includeRisk: { type: "boolean", "x-signaldeck-schema": "signaldeck.schema/2", default: true },
                title: { type: "string", title: "标题" },
                text: { type: "string", title: "原文" },
              },
              required: ["title", "text"],
            },
          },
        },
      },
    },
  ],
};
it("inherits business input and keeps one creation identity after an uncertain response", async () => {
  const submitted: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, options?: RequestInit) => {
      if (url.endsWith("/workflow-packages"))
        return new Response(JSON.stringify(packages));
      if (options?.method === "POST" && url.endsWith("/schedules")) {
        submitted.push(JSON.parse(String(options.body)));
        throw new TypeError("connection lost");
      }
      throw new Error(`Unexpected request: ${url}`);
    }),
  );
  const ui = (
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false },
          },
        })
      }
    >
      <MemoryRouter
        initialEntries={[
          {
            pathname: "/scheduled-tasks/new",
            state: {
              scheduleInput: {
                packageKey: "task-form-fixture",
                workflowKey: "capture",
                name: "保存会议原文",
                parameters: { title: "会议", text: "原文内容" },
                executionOptions: { agentBudgets: { writer: { maxTokens: "unlimited", maxOutputTokens: "provider_default" } } },
              },
            },
          },
        ]}
      >
        <SchedulePage />
      </MemoryRouter>
    </QueryClientProvider>
  );
  const view = render(ui);
  expect(await screen.findByRole("textbox", { name: "标题" })).toHaveValue(
    "会议",
  );
  expect(screen.getByRole("textbox", { name: "原文" })).toHaveValue("原文内容");
  expect(
    screen.queryByRole("tab", { name: "JSON 输入" }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "启用自动执行" }));
  await waitFor(() => expect(submitted).toHaveLength(1));
  await screen.findByText(/尚未确认新安排是否已生效/);
  expect(screen.getByRole("textbox", { name: "原文" })).toBeDisabled();
  view.unmount();
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);
  render(ui);
  expect(await screen.findByRole("textbox", { name: "原文" })).toHaveValue("原文内容");
  expect(screen.getByRole("textbox", { name: "原文" })).toBeDisabled();
  const refresh = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(refresh);
  expect(refresh.defaultPrevented).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "启用自动执行" }));
  await waitFor(() => expect(submitted).toHaveLength(2));
  expect(submitted[1]).toEqual(submitted[0]);
  expect(submitted[0].executionOptions).toEqual({ agentBudgets: { writer: { maxTokens: "unlimited", maxOutputTokens: "provider_default" } } });
  expect(submitted[0].requestId).toEqual(expect.any(String));
  expect(submitted[0].parameters).toEqual({ title: "会议", text: "原文内容" });
});
it("opens a saved schedule over plain HTTP and uses a new request after an accepted execution", async () => {
  stubInsecureContext();
  const identities: string[] = [];
  const schedule = {
    id: "s-1", name: "每天保存会议原文", packageKey: "task-form-fixture", workflowKey: "capture",
    parameters: { title: "会议", text: "原文内容" }, cron: "0 9 * * *", timeZone: "UTC", overlapPolicy: "skip",
    catchupWindowSeconds: 60, paused: false, revision: 1, syncedRevision: 1, syncStatus: "synced", syncErrorCode: null,
  };
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    if (url.endsWith("/workflow-packages")) return new Response(JSON.stringify(packages));
    if (url.endsWith("/schedules/s-1")) return new Response(JSON.stringify(schedule));
    if (url.endsWith("/fires")) return new Response(JSON.stringify({ items: [] }));
    if (url.endsWith("/preview")) return new Response(JSON.stringify({ scope: "applied", paused: false,
      timeZone: "UTC", times: [], observedAt: "2026-09-12T08:00:00Z", desiredRevision: 1, syncedRevision: 1 }));
    if (url.endsWith("/trigger")) {
      const { triggerId } = JSON.parse(String(options?.body));
      identities.push(triggerId);
      return new Response(JSON.stringify({ scheduleId: "s-1", triggerId, status: "accepted" }));
    }
    throw new Error(`Unexpected request: ${url}`);
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>
      <MemoryRouter initialEntries={["/scheduled-tasks/s-1"]}>
        <Routes><Route path="/scheduled-tasks/:scheduleId" element={<SchedulePage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const trigger = await screen.findByRole("button", { name: "立即执行" });
  await waitFor(() => expect(trigger).toBeEnabled());
  fireEvent.click(trigger);
  expect(await screen.findByText("已接受执行请求")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "立即执行" }));
  await waitFor(() => expect(identities).toHaveLength(2));
  expect(identities[1]).not.toBe(identities[0]);
});
const savedSchedule = {
  id: "s-1", name: "每天保存会议原文", packageKey: "task-form-fixture", workflowKey: "capture",
  parameters: { title: "会议", text: "原文内容" }, executionOptions: { agentBudgets: {} },
  cron: "0 9 * * *", timeZone: "UTC", overlapPolicy: "skip", catchupWindowSeconds: 60, paused: false,
  revision: 1, syncedRevision: 1, syncStatus: "synced", syncErrorCode: null, desiredDeleted: false,
};
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
function openSchedule(command: (method: string, body?: Record<string, unknown>) => Response, current: () => Response | Promise<Response>) {
  let previews = 0;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    if (url.endsWith("/workflow-packages")) return json(packages);
    if (url.endsWith("/schedules/s-1"))
      return options?.method === "GET" ? current() : command(String(options?.method), options?.body ? JSON.parse(String(options.body)) : undefined);
    if (url.endsWith("/fires")) return json({ items: [] });
    // The engine stops answering after the page has loaded.
    if (url.endsWith("/preview")) return previews++ ? new Promise<Response>(() => {}) : json({ scope: "applied", paused: false,
      timeZone: "UTC", times: [], observedAt: "2026-09-12T08:00:00Z", desiredRevision: 1, syncedRevision: 1 });
    throw new Error(`Unexpected request: ${url}`);
  }));
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/scheduled-tasks/s-1"]}>
        <Routes>
          <Route path="/scheduled-tasks/:scheduleId" element={<SchedulePage />} />
          <Route path="/scheduled-tasks" element={<p>自动执行列表</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
}
it("shows a change stored despite a failed save as not yet applied, and keeps an unstored change unsaved", async () => {
  let stored: object = savedSchedule;
  let attempts = 0;
  openSchedule((_method, body) => {
    attempts += 1;
    if (attempts === 1) return json({ code: "schedule_busy", message: "Schedule update is in progress" }, 503);
    // The revision is committed before the engine update fails; stored JSON comes back with reordered keys.
    const { title, text } = body!.parameters as Record<string, string>;
    stored = { ...savedSchedule, ...body, parameters: { text, title }, revision: 2, syncStatus: "failed", syncErrorCode: "schedule_sync_failed" };
    return json({ code: "schedule_sync_failed", message: "Schedule synchronization failed" }, 503);
  }, () => json(stored));
  fireEvent.change(await screen.findByRole("textbox", { name: "原文" }), { target: { value: "修改后的原文" } });
  fireEvent.change(screen.getByLabelText("当地时间"), { target: { value: "10:00" } });
  fireEvent.click(screen.getByRole("button", { name: "保存安排" }));
  expect(await screen.findByText("暂时未能完成操作")).toBeVisible();
  expect(screen.getByText(/有尚未保存的修改/)).toBeVisible();
  expect(screen.getByText("安排已生效")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "保存安排" }));
  expect(await screen.findByText("安排未能生效")).toBeVisible();
  expect(screen.getByText(/修改尚未生效，之前的安排可能仍在执行/)).toBeVisible();
  expect(screen.queryByText(/有尚未保存的修改/)).not.toBeInTheDocument();
  expect(screen.queryByText("安排已生效")).not.toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "原文" })).toHaveValue("修改后的原文");
  expect(screen.getByLabelText("当地时间")).toHaveValue("10:00");
});
it("shows a failed save at once, while the stored settings are still being read again", async () => {
  let reads = 0;
  openSchedule(() => json({ code: "schedule_busy", message: "Schedule update is in progress" }, 503),
    () => reads++ ? new Promise<Response>(() => {}) : json(savedSchedule));
  fireEvent.change(await screen.findByRole("textbox", { name: "原文" }), { target: { value: "修改后的原文" } });
  fireEvent.click(screen.getByRole("button", { name: "保存安排" }));
  expect(await screen.findByText("暂时未能完成操作")).toBeVisible();
  expect(screen.getByText(/有尚未保存的修改/)).toBeVisible();
});
it("shows a deletion stored despite a failed response as still stopping", async () => {
  let stored: object = savedSchedule;
  openSchedule(() => {
    stored = { ...savedSchedule, desiredDeleted: true, revision: 2, syncStatus: "failed", syncErrorCode: "schedule_sync_failed" };
    return json({ code: "schedule_sync_failed", message: "Schedule synchronization failed" }, 503);
  }, () => json(stored));
  const trigger = await screen.findByRole("button", { name: "立即执行" });
  await waitFor(() => expect(trigger).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "删除安排" }));
  fireEvent.click(await screen.findByRole("button", { name: "删除" }));
  expect(await screen.findByText("正在停止未来自动执行")).toBeVisible();
  expect(screen.getByText(/删除尚未生效，之前的安排可能仍在执行/)).toBeVisible();
  expect(screen.queryByText(/再次保存/)).not.toBeInTheDocument();
  expect(screen.queryByText("安排已生效")).not.toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("button", { name: "立即执行" })).toBeDisabled());
  // A deleted schedule is never brought back by saving it again.
  expect(screen.getByRole("button", { name: "保存安排" })).toBeDisabled();
  expect(screen.getByRole("textbox", { name: "安排名称" })).toBeDisabled();
});
it("shows a schedule as deleted once its deletion has taken effect, even when the response was lost", async () => {
  let deleted = false;
  openSchedule(() => {
    deleted = true;
    throw new TypeError("connection lost");
  }, () => deleted ? json({ code: "schedule_not_found", message: "Schedule is unavailable" }, 404) : json(savedSchedule));
  fireEvent.click(await screen.findByRole("button", { name: "删除安排" }));
  fireEvent.click(await screen.findByRole("button", { name: "删除" }));
  expect(await screen.findByText("安排已删除")).toBeVisible();
  expect(screen.getByRole("link", { name: "返回自动执行" })).toHaveAttribute("href", "/scheduled-tasks");
  expect(screen.getByRole("button", { name: "刷新执行记录" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "立即执行" })).not.toBeInTheDocument();
});
it("discards edits made before a deletion that is stored but not yet applied", async () => {
  // The stored inputs lack a field the task requires.
  let stored: object = { ...savedSchedule, parameters: { title: "会议" } };
  openSchedule(() => {
    stored = { ...stored, desiredDeleted: true, revision: 2, syncStatus: "failed", syncErrorCode: "schedule_sync_failed" };
    return json({ code: "schedule_sync_failed", message: "Schedule synchronization failed" }, 503);
  }, () => json(stored));
  fireEvent.change(await screen.findByRole("textbox", { name: "安排名称" }), { target: { value: "改过的安排名称" } });
  expect(screen.getByText(/有尚未保存的修改/)).toBeVisible();
  expect(await screen.findByText(/业务信息尚未填写完成/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "删除安排" }));
  fireEvent.click(await screen.findByRole("button", { name: "删除" }));
  expect(await screen.findByText("正在停止未来自动执行")).toBeVisible();
  // The schedule can no longer be saved, so nothing asks to save it first.
  expect(screen.queryByText(/有尚未保存的修改/)).not.toBeInTheDocument();
  expect(screen.queryByText(/请先保存本次修改/)).not.toBeInTheDocument();
  expect(screen.queryByText(/业务信息尚未填写完成/)).not.toBeInTheDocument();
  await waitFor(() => expect(scheduleDrafts.has("s-1")).toBe(false));
  const refresh = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(refresh);
  expect(refresh.defaultPrevented).toBe(false);
});
it("drops a rejected save's prompt once the schedule's deletion is stored", async () => {
  let stored: object = savedSchedule;
  openSchedule(() => {
    stored = { ...stored, desiredDeleted: true, revision: 2, syncStatus: "failed", syncErrorCode: "schedule_sync_failed" };
    return json({ code: "schedule_sync_failed", message: "Schedule synchronization failed" }, 503);
  }, () => json(stored));
  fireEvent.change(await screen.findByRole("spinbutton", { name: "错过后多久内补做（秒）" }), { target: { value: "5" } });
  fireEvent.click(screen.getByRole("button", { name: "保存安排" }));
  expect(await screen.findByText("补做期限至少为 10 秒，请调整后保存。")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "删除安排" }));
  fireEvent.click(await screen.findByRole("button", { name: "删除" }));
  expect(await screen.findByText("正在停止未来自动执行")).toBeVisible();
  expect(screen.queryByText("补做期限至少为 10 秒，请调整后保存。")).not.toBeInTheDocument();
});
// The response to a request to run the schedule now is lost.
function loseRunRequests() {
  const serve = fetch;
  vi.stubGlobal("fetch", vi.fn((url: string, options?: RequestInit) =>
    url.endsWith("/schedules/s-1/trigger") ? Promise.reject(new TypeError("connection lost")) : serve(url, options)));
}
it("points an unconfirmed run request to the results once the schedule's deletion is stored", async () => {
  let stored: object = savedSchedule;
  const deleteSchedule = () => {
    stored = { ...savedSchedule, desiredDeleted: true, revision: 2, syncStatus: "failed", syncErrorCode: "schedule_sync_failed" };
    return json({ code: "schedule_sync_failed", message: "Schedule synchronization failed" }, 503);
  };
  openSchedule(deleteSchedule, () => json(stored));
  loseRunRequests();
  const trigger = await screen.findByRole("button", { name: "立即执行" });
  await waitFor(() => expect(trigger).toBeEnabled());
  fireEvent.click(trigger);
  expect(await screen.findByText(/请点击“确认执行请求”核对/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "删除安排" }));
  fireEvent.click(await screen.findByRole("button", { name: "删除" }));
  expect(await screen.findByText("正在停止未来自动执行")).toBeVisible();
  // The deleted schedule can no longer confirm the request, so nothing offers to.
  expect(screen.queryByText(/请点击“确认执行请求”核对/)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "确认执行请求" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "立即执行" })).toBeDisabled();
  expect(screen.getByText(/任务可能已经开始/)).toBeVisible();
  expect(screen.getByRole("link", { name: "查看结果" })).toHaveAttribute("href", "/runs?origin=schedule");
  expect(scheduleTriggerDrafts.has("s-1")).toBe(false);
  // Reopening the schedule does not bring the request back.
  cleanup();
  openSchedule(deleteSchedule, () => json(stored));
  expect(await screen.findByText("正在停止未来自动执行")).toBeVisible();
  expect(screen.queryByText(/任务可能已经开始/)).not.toBeInTheDocument();
});
it("stops offering changes to a schedule whose task is unavailable once its deletion is stored", async () => {
  let stored: object = { ...savedSchedule, workflowKey: "retired" };
  openSchedule(() => {
    stored = { ...stored, desiredDeleted: true, revision: 2, syncStatus: "failed", syncErrorCode: "schedule_sync_failed" };
    return json({ code: "schedule_sync_failed", message: "Schedule synchronization failed" }, 503);
  }, () => json(stored));
  expect(await screen.findByText(/你仍可修改时间或暂停安排/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "删除安排" }));
  fireEvent.click(await screen.findByRole("button", { name: "删除" }));
  expect(await screen.findByText("正在停止未来自动执行")).toBeVisible();
  expect(screen.getByRole("textbox", { name: "安排名称" })).toBeDisabled();
  expect(screen.queryByText(/你仍可修改时间或暂停安排/)).not.toBeInTheDocument();
});
const storedDeletion = { ...savedSchedule, desiredDeleted: true, revision: 2, syncStatus: "failed", syncErrorCode: "schedule_sync_failed" };
const scheduleNotFound = () => json({ code: "schedule_not_found", message: "Schedule is unavailable" }, 404);
const noCommand = (): Response => { throw new Error("Unexpected schedule command"); };
// Requests to run the schedule now get these answers in turn; a thrown error is a lost response.
function answerRunRequests(...answers: (() => Response)[]) {
  const serve = fetch;
  vi.stubGlobal("fetch", vi.fn((url: string, options?: RequestInit) =>
    url.endsWith("/schedules/s-1/trigger") ? Promise.resolve().then(answers.shift()!) : serve(url, options)));
}
async function requestRunNow() {
  const trigger = await screen.findByRole("button", { name: "立即执行" });
  await waitFor(() => expect(trigger).toBeEnabled());
  fireEvent.click(trigger);
}
async function requestRunNowThenConfirm() {
  await requestRunNow();
  expect(await screen.findByText(/请点击“确认执行请求”核对/)).toBeVisible();
  const confirm = screen.getByRole("button", { name: "确认执行请求" });
  await waitFor(() => expect(confirm).toBeEnabled());
  fireEvent.click(confirm);
}
it("keeps a sent run request warning when stored deletion takes effect on the same page", async () => {
  let stored: object = savedSchedule;
  let deleted = false;
  const client = openSchedule(noCommand, () => deleted ? scheduleNotFound() : json(stored));
  answerRunRequests(() => { throw new TypeError("connection lost"); }, () => {
    // Another window stored the schedule's deletion after the first request was sent.
    stored = storedDeletion;
    return scheduleNotFound();
  });
  await requestRunNowThenConfirm();
  expect(await screen.findByText("正在停止未来自动执行")).toBeVisible();
  expect(screen.getByText(/任务可能已经开始/)).toBeVisible();
  expect(screen.getByRole("link", { name: "查看结果" })).toHaveAttribute("href", "/runs?origin=schedule");
  await waitFor(() => expect(hasRetainedWork()).toBe(false));
  deleted = true;
  await act(() => client.refetchQueries({ queryKey: queryKeys.platform.schedules.detail("s-1"), exact: true }));
  expect(await screen.findByText("安排已删除")).toBeVisible();
  expect(screen.getByText(/任务可能已经开始/)).toBeVisible();
  expect(screen.getByRole("link", { name: "查看结果" })).toHaveAttribute("href", "/runs?origin=schedule");
  expect(screen.queryByRole("button", { name: "确认执行请求" })).not.toBeInTheDocument();
  expect(hasRetainedWork()).toBe(false);
});
it("keeps a sent run request unconfirmed when confirming it finds the schedule deleted", async () => {
  let deleted = false;
  openSchedule(noCommand, () => deleted ? scheduleNotFound() : json(savedSchedule));
  answerRunRequests(() => { throw new TypeError("connection lost"); }, () => {
    // Another window deleted the schedule after the first request was sent.
    deleted = true;
    return scheduleNotFound();
  });
  await requestRunNowThenConfirm();
  expect(await screen.findByText("安排已删除")).toBeVisible();
  expect(screen.getByText(/任务可能已经开始/)).toBeVisible();
  expect(screen.getByRole("link", { name: "查看结果" })).toHaveAttribute("href", "/runs?origin=schedule");
  await waitFor(() => expect(hasRetainedWork()).toBe(false));
});
it("does not warn about a first run request refused because the schedule's deletion is stored", async () => {
  let stored: object = savedSchedule;
  openSchedule(noCommand, () => json(stored));
  answerRunRequests(() => {
    stored = storedDeletion;
    return scheduleNotFound();
  });
  await requestRunNow();
  expect(await screen.findByText("正在停止未来自动执行")).toBeVisible();
  expect(screen.queryByText(/任务可能已经开始/)).not.toBeInTheDocument();
  expect(scheduleTriggerDrafts.has("s-1")).toBe(false);
});
it("keeps nothing for a schedule whose deletion took effect at once", async () => {
  let deleted = false;
  openSchedule(() => {
    deleted = true;
    return new Response(null, { status: 204 });
  }, () => deleted ? scheduleNotFound() : json(savedSchedule));
  loseRunRequests();
  await requestRunNow();
  expect(await screen.findByText(/请点击“确认执行请求”核对/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "删除安排" }));
  fireEvent.click(await screen.findByRole("button", { name: "删除" }));
  await waitFor(() => expect(hasRetainedWork()).toBe(false));
  expect(scheduleDrafts.has("s-1")).toBe(false);
  expect(scheduleTriggerDrafts.has("s-1")).toBe(false);
});
it("keeps nothing for a deleted schedule when reading it again fails", async () => {
  let deleted = false;
  openSchedule(() => {
    deleted = true;
    return new Response(null, { status: 204 });
  }, () => deleted ? Promise.reject(new TypeError("connection lost")) : json(savedSchedule));
  // The engine keeps answering previews, so refreshing the schedule after its deletion settles.
  const serve = fetch;
  vi.stubGlobal("fetch", vi.fn((url: string, options?: RequestInit) => url.endsWith("/schedules/s-1/preview")
    ? Promise.resolve(json({ scope: "applied", paused: false, timeZone: "UTC", times: [],
      observedAt: "2026-09-12T08:00:00Z", desiredRevision: 1, syncedRevision: 1 }))
    : serve(url, options)));
  loseRunRequests();
  await requestRunNow();
  expect(await screen.findByText(/请点击“确认执行请求”核对/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "删除安排" }));
  fireEvent.click(await screen.findByRole("button", { name: "删除" }));
  expect(await screen.findByText("自动执行列表")).toBeVisible();
  await waitFor(() => expect(hasRetainedWork()).toBe(false));
});
it("points an unconfirmed run request to the results once the schedule's deletion has taken effect", async () => {
  let deleted = false;
  openSchedule(() => {
    deleted = true;
    throw new TypeError("connection lost");
  }, () => deleted ? scheduleNotFound() : json(savedSchedule));
  loseRunRequests();
  await requestRunNow();
  expect(await screen.findByText(/请点击“确认执行请求”核对/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "删除安排" }));
  fireEvent.click(await screen.findByRole("button", { name: "删除" }));
  expect(await screen.findByText("安排已删除")).toBeVisible();
  expect(screen.getByText(/任务可能已经开始/)).toBeVisible();
  expect(screen.getByRole("link", { name: "查看结果" })).toHaveAttribute("href", "/runs?origin=schedule");
  await waitFor(() => expect(hasRetainedWork()).toBe(false));
});
