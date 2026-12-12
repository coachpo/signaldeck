import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { stubInsecureContext } from "@/test/insecure-context";
import { hasRetainedWork } from "@/lib/retained-work";
import { queryKeys } from "@/lib/query-keys";
import type { Schedule, ScheduleConfig } from "@/lib/types/workflow-platform";
import { SchedulesPage } from "./schedule-list";
import { scheduleCreationDrafts, scheduleDrafts, scheduleTriggerDrafts } from "./schedule-drafts";

afterEach(() => { vi.unstubAllGlobals(); scheduleCreationDrafts.clear(); scheduleDrafts.clear(); scheduleTriggerDrafts.clear(); });
function stubSchedules(trigger: (body: { triggerId: string }) => Response | Promise<Response>) {
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    if (url.endsWith("/workflow-packages")) return new Response(JSON.stringify({ items: [] }));
    if (url.endsWith("/schedules")) return new Response(JSON.stringify({ items: [{
      id: "s-1", name: "每天整理", packageKey: "p-1", workflowKey: "w-1", parameters: {},
      cron: "0 9 * * *", timeZone: "UTC", overlapPolicy: "skip", catchupWindowSeconds: 60,
      paused: true, revision: 1, syncedRevision: 1, syncStatus: "synced", syncErrorCode: null,
    }] }));
    if (url.endsWith("/fires")) return new Response(JSON.stringify({ items: [] }));
    if (url.endsWith("/preview")) return new Response(JSON.stringify({ scope: "applied", paused: true,
      timeZone: "UTC", times: [], observedAt: "2026-09-12T08:00:00Z", desiredRevision: 1, syncedRevision: 1 }));
    if (url.endsWith("/trigger")) return trigger(JSON.parse(String(options?.body)));
    throw new Error(`Unexpected ${url}`);
  }));
}
const schedulesPage = (client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })) => <QueryClientProvider client={client}>
  <MemoryRouter><SchedulesPage /></MemoryRouter>
</QueryClientProvider>;
it("retains an uncertain manual execution through leaving and returning", async () => {
  const requests: unknown[] = [];
  stubSchedules((body) => { requests.push(body); throw new TypeError("offline"); });
  const ui = schedulesPage();
  const view = render(ui);
  fireEvent.click(await screen.findByRole("button", { name: "立即执行" }));
  await waitFor(() => expect(requests).toHaveLength(1));
  await screen.findByText(/执行请求尚未确认/);
  expect(screen.getByRole("button", { name: "恢复" })).toBeDisabled();
  view.unmount();
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);
  render(ui);
  fireEvent.click(await screen.findByRole("button", { name: "确认执行请求" }));
  await waitFor(() => expect(requests).toHaveLength(2));
  expect(requests[1]).toEqual(requests[0]);
});
it("releases the off-page refresh warning when the manual trigger is acknowledged", async () => {
  let accept!: () => void;
  const receipt = new Promise<void>((resolve) => { accept = resolve; });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  stubSchedules(({ triggerId }) => receipt.then(() => json({ triggerId, scheduleId: "s-1", status: "accepted" })));
  const page = render(schedulesPage(client));
  fireEvent.click(await screen.findByRole("button", { name: "立即执行" }));
  await screen.findByText(/执行请求尚未确认/);
  page.unmount();
  const canLeave = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  expect(canLeave()).toBe(false);
  accept();
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(canLeave()).toBe(true);
});
it("lists schedules over plain HTTP and uses a new request after an accepted execution", async () => {
  stubInsecureContext();
  const identities: string[] = [];
  stubSchedules(({ triggerId }) => {
    identities.push(triggerId);
    return new Response(JSON.stringify({ scheduleId: "s-1", triggerId, status: "accepted" }));
  });
  render(schedulesPage());
  fireEvent.click(await screen.findByRole("button", { name: "立即执行" }));
  expect(await screen.findByText("已请求执行，打开安排可跟进结果。")).toBeVisible();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "立即执行" }));
  await waitFor(() => expect(identities).toHaveLength(2));
  expect(identities[1]).not.toBe(identities[0]);
});
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
it("shows the stored state after resuming fails with a stored change", async () => {
  let stored = {
    id: "s-1", name: "每天整理", packageKey: "p-1", workflowKey: "w-1", parameters: {},
    cron: "0 9 * * *", timeZone: "UTC", overlapPolicy: "skip", catchupWindowSeconds: 60,
    paused: true, revision: 1, syncedRevision: 1, syncStatus: "synced", syncErrorCode: null as string | null,
  };
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    if (url.endsWith("/workflow-packages")) return json({ items: [] });
    if (url.endsWith("/schedules")) return json({ items: [stored] });
    if (url.endsWith("/schedules/s-1") && options?.method === "PATCH") {
      // The revision is committed before the engine update fails.
      stored = { ...stored, ...JSON.parse(String(options.body)), revision: 2, syncStatus: "failed", syncErrorCode: "schedule_sync_failed" };
      return json({ code: "schedule_sync_failed", message: "Schedule synchronization failed" }, 503);
    }
    if (url.endsWith("/fires")) return json({ items: [] });
    if (url.endsWith("/preview")) return json({ scope: "applied", paused: true,
      timeZone: "UTC", times: [], observedAt: "2026-09-12T08:00:00Z", desiredRevision: 1, syncedRevision: 1 });
    throw new Error(`Unexpected ${url}`);
  }));
  render(schedulesPage());
  fireEvent.click(await screen.findByRole("button", { name: "恢复" }));
  expect(await screen.findByText(/修改未能生效，之前的安排可能仍在执行/)).toBeVisible();
  expect(screen.getByText(/启用尚未确认/)).toBeVisible();
  expect(screen.getByRole("button", { name: "暂停" })).toBeVisible();
});
it("shows a stored deletion that has not taken effect as still being deleted, without advice to save again", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.endsWith("/workflow-packages")) return json({ items: [] });
    if (url.endsWith("/schedules")) return json({ items: [{
      id: "s-1", name: "每天整理", packageKey: "p-1", workflowKey: "w-1", parameters: {},
      cron: "0 9 * * *", timeZone: "UTC", overlapPolicy: "skip", catchupWindowSeconds: 60, paused: false,
      revision: 2, syncedRevision: 1, syncStatus: "failed", syncErrorCode: "schedule_sync_failed", desiredDeleted: true,
    }] });
    if (url.endsWith("/fires")) return json({ items: [] });
    if (url.endsWith("/preview")) return json({ scope: "applied", paused: false,
      timeZone: "UTC", times: [], observedAt: "2026-09-12T08:00:00Z", desiredRevision: 2, syncedRevision: 1 });
    throw new Error(`Unexpected ${url}`);
  }));
  render(schedulesPage());
  expect(await screen.findByText(/删除尚未生效，之前的安排可能仍在执行/)).toBeVisible();
  expect(screen.getByText(/正在删除/)).toBeVisible();
  expect(screen.queryByText(/再次保存/)).not.toBeInTheDocument();
  expect(screen.queryByText(/启用尚未确认/)).not.toBeInTheDocument();
});
const listedSchedule: Schedule = {
  id: "s-1", name: "每天整理", packageKey: "p-1", workflowKey: "w-1", parameters: {},
  cron: "0 9 * * *", timeZone: "UTC", overlapPolicy: "skip", catchupWindowSeconds: 60, paused: false,
  revision: 1, syncedRevision: 1, syncStatus: "synced", syncErrorCode: null, desiredDeleted: false,
};
const storedDeletion = { ...listedSchedule, desiredDeleted: true, revision: 2, syncStatus: "failed", syncErrorCode: "schedule_sync_failed" };
// Requests to run s-1 now get these answers in turn; a thrown error is a lost response.
function listSchedules(items: () => object[], ...runAnswers: (() => Response)[]) {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.endsWith("/workflow-packages")) return json({ items: [] });
    if (url.endsWith("/schedules")) return json({ items: items() });
    if (url.endsWith("/fires")) return json({ items: [] });
    if (url.endsWith("/preview")) return json({ scope: "applied", paused: false,
      timeZone: "UTC", times: [], observedAt: "2026-09-12T08:00:00Z", desiredRevision: 1, syncedRevision: 1 });
    if (url.endsWith("/schedules/s-1/trigger")) return runAnswers.shift()!();
    throw new Error(`Unexpected ${url}`);
  }));
  render(schedulesPage());
}
it("points an unconfirmed run request to the results once the schedule's deletion is stored", async () => {
  let items: object[] = [listedSchedule];
  listSchedules(() => items, () => {
    // Another window stores the schedule's deletion while this response is lost.
    items = [storedDeletion];
    throw new TypeError("connection lost");
  });
  fireEvent.click(await screen.findByRole("button", { name: "立即执行" }));
  expect(await screen.findByText(/正在删除/)).toBeVisible();
  // The deleted schedule can no longer confirm the request, so nothing offers to.
  expect(screen.queryByText(/请点击“确认执行请求”核对/)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "确认执行请求" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "立即执行" })).toBeDisabled();
  expect(screen.getByText(/任务可能已经开始/)).toBeVisible();
  expect(screen.getByRole("link", { name: "查看结果" })).toHaveAttribute("href", "/runs?origin=schedule");
  await waitFor(() => expect(scheduleTriggerDrafts.has("s-1")).toBe(false));
  const refresh = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(refresh);
  expect(refresh.defaultPrevented).toBe(false);
});
it("keeps a sent run request unconfirmed when confirming it finds the schedule's deletion stored", async () => {
  let items: object[] = [listedSchedule];
  listSchedules(() => items, () => { throw new TypeError("connection lost"); }, () => {
    // Another window stored the schedule's deletion after the first request was sent.
    items = [storedDeletion];
    return json({ code: "schedule_not_found", message: "Schedule is unavailable" }, 404);
  });
  fireEvent.click(await screen.findByRole("button", { name: "立即执行" }));
  const confirm = await screen.findByRole("button", { name: "确认执行请求" });
  await waitFor(() => expect(confirm).toBeEnabled());
  fireEvent.click(confirm);
  expect(await screen.findByText(/正在删除/)).toBeVisible();
  expect(screen.getByText(/任务可能已经开始/)).toBeVisible();
  expect(screen.getByRole("link", { name: "查看结果" })).toHaveAttribute("href", "/runs?origin=schedule");
  await waitFor(() => expect(scheduleTriggerDrafts.has("s-1")).toBe(false));
});

const retainScheduleDraft = (key: string, value: ScheduleConfig, creationUncertain = false) =>
  (value.id ? scheduleDrafts : scheduleCreationDrafts).set(key, { value, saved: { ...value, name: "原始名称" }, creationUncertain });

it("releases retained work after fresh reads confirm missing schedules were deleted", async () => {
  const other = { ...listedSchedule, id: "s-2" };
  retainScheduleDraft(other.id, { ...other, name: "未保存的名称" });
  scheduleTriggerDrafts.set(listedSchedule.id, { triggerId: "sent-request", inFlight: 0, uncertain: true });
  expect(hasRetainedWork()).toBe(true);

  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 15_000 } } });
  client.setQueryData(queryKeys.platform.schedules.detail(listedSchedule.id), listedSchedule);
  client.setQueryData(queryKeys.platform.schedules.detail(other.id), other);
  const requested: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.endsWith("/workflow-packages") || url.endsWith("/schedules")) return json({ items: [] });
    if (url.endsWith("/schedules/s-1") || url.endsWith("/schedules/s-2")) {
      requested.push(url.split("/").at(-1)!);
      return json({ code: "schedule_not_found", message: "Schedule is unavailable" }, 404);
    }
    throw new Error(`Unexpected ${url}`);
  }));

  render(schedulesPage(client));
  expect(await screen.findByText("暂无自动执行安排")).toBeVisible();
  await waitFor(() => expect(hasRetainedWork()).toBe(false));
  expect(requested.sort()).toEqual(["s-1", "s-2"]);
});

it.each([200, 404])("retains a new draft and reuses a trigger identity when absence is not confirmed (detail %i)", async (status) => {
  retainScheduleDraft("null", { ...listedSchedule, id: undefined, creationId: "creation-request" }, true);
  scheduleTriggerDrafts.set(listedSchedule.id, { triggerId: "sent-request", inFlight: 0, uncertain: true });
  let listed = false;
  const checked: string[] = [];
  const triggered: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    if (url.endsWith("/schedules")) return json({ items: listed ? [listedSchedule] : [] });
    if (url.endsWith("/workflow-packages") || url.endsWith("/fires")) return json({ items: [] });
    if (url.endsWith("/preview")) return json({ scope: "applied", paused: false,
      timeZone: "UTC", times: [], observedAt: "2026-09-12T08:00:00Z", desiredRevision: 1, syncedRevision: 1 });
    if (url.endsWith("/schedules/s-1/trigger")) {
      const body = JSON.parse(String(options?.body));
      triggered.push(body);
      return json({ triggerId: body.triggerId, status: "accepted" });
    }
    checked.push(url.split("/").at(-1)!);
    return status === 200 ? json(listedSchedule) : json({ code: "route_not_found", message: "No route" }, 404);
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(schedulesPage(client));
  expect(await screen.findByText("暂无自动执行安排")).toBeVisible();
  await waitFor(() => expect(checked).toEqual(["s-1"]));

  listed = true;
  await act(() => client.refetchQueries({ queryKey: queryKeys.platform.schedules.list() }));
  fireEvent.click(await screen.findByRole("button", { name: "确认执行请求" }));
  expect(await screen.findByText("已请求执行，打开安排可跟进结果。")).toBeVisible();
  expect(triggered).toEqual([{ triggerId: "sent-request" }]);
  expect(hasRetainedWork()).toBe(true);
  expect(checked).toEqual(["s-1"]);
});
