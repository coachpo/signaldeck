import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { workflowPlatformApi } from "@/lib/api/workflow-platform";
import { queryKeys } from "@/lib/query-keys";
import { editorPath } from "@/lib/editor-path";
import type { Schedule } from "@/lib/types/workflow-platform";
import { ExecutionDiagnostic } from "./execution-diagnostic";
import { scheduleFireLabel } from "@/lib/schedule-frequency";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardHeader,
  CardTitle,
  CardContent,
  CardDescription,
} from "@/components/ui/card";
import { ResourceStatusBadge } from "@/components/shared/resource-status-strip";
import { InventoryStatePanel } from "@/components/shared/inventory-state-panel";
import { PageContextBar } from "@/components/shared/page-context-bar";
import { WorkspacePageShell } from "@/components/shared/workspace-page-shell";
import { useScheduleFires } from "@/hooks/use-workflow-platform";
import { RequestError } from "./feedback";
import { confirmScheduleCreation, forgetSchedule, isScheduleNotFound, scheduleTriggerDrafts } from "./schedule-drafts";

export function TriggerNotice({ schedule }: { schedule: Schedule }) {
  return <p role="alert" className="text-sm">
    执行请求尚未确认，任务可能已经开始。
    {schedule.desiredDeleted ? (
      <>请<Link className="underline" to="/runs?origin=schedule">查看结果</Link>核对，避免重复执行。</>
    ) : schedule.syncErrorCode === "schedule_invalid" ? (
      <>请先<Link className="underline" to={editorPath("/scheduled-tasks", schedule.id)} target="_blank" rel="noopener">在另一窗口修复安排</Link>，保存有效的执行时间后回到本页点击“确认执行请求”，避免重复执行。</>
    ) : "请点击“确认执行请求”核对，避免重复执行。"}
  </p>;
}

type HistoryEntry =
  | { previouslyLoaded: true; runUncertain: boolean }
  | { previouslyLoaded?: false; reload: () => Promise<{ error: unknown }> };

export function ArchivedSchedule({ scheduleId, ...entry }: { scheduleId: string } & HistoryEntry) {
  const query = useScheduleFires(scheduleId);
  const [unconfirmed] = useState(() => scheduleTriggerDrafts.has(scheduleId));
  const client = useQueryClient();
  const detailKey = queryKeys.platform.schedules.detail(scheduleId);
  // A new schedule may have been committed between a cold 404 and the history
  // read. Use a separate check so the original lookup never re-enters loading.
  const confirmation = useQuery({
    queryKey: [...detailKey, "archived"],
    enabled: !entry.previouslyLoaded && !!query.data,
    retry: false,
    queryFn: async ({ signal }) => {
      try {
        const current = await workflowPlatformApi.schedule(scheduleId);
        // A write or leaving this check can retire its request while the
        // transport is still returning the previous revision.
        if (!signal.aborted) client.setQueryData(detailKey, current);
        return false;
      } catch (error) {
        if (isScheduleNotFound(error)) return true;
        throw error;
      }
    },
  });
  const deleted = entry.previouslyLoaded || confirmation.data === true;
  useEffect(() => {
    if (!deleted) return;
    // Unlike the initial 404, a confirmed archive proves this creation existed.
    confirmScheduleCreation(scheduleId);
    forgetSchedule(scheduleId);
  }, [scheduleId, deleted]);
  const runUncertain = entry.previouslyLoaded ? entry.runUncertain : unconfirmed;
  async function retry() {
    if (confirmation.isError) await confirmation.refetch();
    else if (!entry.previouslyLoaded && isScheduleNotFound((await entry.reload()).error))
      await query.refetch();
  }
  return (
    <WorkspacePageShell
      contextBar={<PageContextBar
        title={deleted ? "安排已删除" : "重复安排"}
        description={runUncertain && (
          <>
            执行请求尚未确认，任务可能已经开始。请<Link className="underline" to="/runs?origin=schedule">查看结果</Link>核对，避免重复执行。
          </>
        )}
        actions={<Button asChild variant="outline"><Link to="/scheduled-tasks">返回自动执行</Link></Button>}
      />}
    >
      {deleted ? (
        <FireHistory query={query} />
      ) : query.isError || confirmation.isError ? (
        <RequestError error={query.error || confirmation.error} retry={() => void retry()} />
      ) : (
        <InventoryStatePanel title="正在读取执行记录…" />
      )}
    </WorkspacePageShell>
  );
}

export function ScheduleFireHistory({ scheduleId }: { scheduleId: string }) {
  const query = useScheduleFires(scheduleId);
  return <FireHistory query={query} />;
}

function FireHistory({ query }: { query: ReturnType<typeof useScheduleFires> }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>执行记录</CardTitle>
        <CardDescription>
          每次执行保留独立来源、实际状态和对应结果。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Button variant="outline" onClick={() => void query.refetch()}>
          刷新执行记录
        </Button>
        <RequestError error={query.error} />
        {query.isPending && <InventoryStatePanel title="正在读取执行记录…" />}
        {query.data?.items.length === 0 && (
          <InventoryStatePanel title="暂无执行记录" />
        )}
        {query.data?.items.map((fire) => (
          <article
            key={fire.triggerId}
            className="flex min-w-0 flex-col gap-2 rounded-lg bg-ui-surface-grouped p-3"
          >
            <div className="flex flex-wrap items-center gap-2">
              <ResourceStatusBadge
                label={scheduleFireLabel(fire.status)}
                tone={
                  ["failed", "launch_failed"].includes(fire.status)
                    ? "danger"
                    : "neutral"
                }
              />
              <time dateTime={fire.scheduledAt}>
                {new Date(fire.scheduledAt).toLocaleString()}
              </time>
              {fire.runId ? (
                <Button asChild variant="outline">
                  <Link to={`/runs/${encodeURIComponent(fire.runId)}`}>
                    查看结果
                  </Link>
                </Button>
              ) : (
                <span className="text-sm text-muted-foreground">
                  尚未生成结果
                </span>
              )}
            </div>
            {/* A fire with a Run is explained by that Run's result. */}
            {fire.errorCode && !fire.runId && (
              <ExecutionDiagnostic code={fire.errorCode} hasRun={false} />
            )}
          </article>
        ))}
      </CardContent>
    </Card>
  );
}
