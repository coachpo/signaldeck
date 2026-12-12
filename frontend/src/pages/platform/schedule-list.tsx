import { useEffect, useState } from "react";
import { editorPath } from "@/lib/editor-path";
import { scheduleConfigKey, scheduleDrafts, useReconcileUnlistedScheduleDrafts, useScheduleSaveNotice } from "./schedule-drafts";
import { useScheduleTrigger } from "./use-schedule-trigger";
import { TriggerNotice } from "./schedule-fire-history";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";
import { InventoryPageShell } from "@/components/shared/inventory-page-shell";
import { InventoryStatePanel } from "@/components/shared/inventory-state-panel";
import {
  Card,
  CardHeader,
  CardTitle,
  CardContent,
  CardDescription,
} from "@/components/ui/card";
import {
  usePlatformSchedules,
  usePlatformMutations,
  useScheduleFires,
  useScheduleSaving,
  usePackages,
} from "@/hooks/use-workflow-platform";
import { scheduleFireLabel } from "@/lib/schedule-frequency";
import { scheduleSummary } from "@/lib/schedule-frequency";
import type { Schedule } from "@/lib/types/workflow-platform";
import { AppliedSchedulePreview } from "./schedule-timing";
import { RequestError } from "./feedback";

function ScheduleRow({
  schedule: s,
  pendingRead,
  taskName,
}: {
  schedule: Schedule;
  pendingRead: ReturnType<typeof usePlatformSchedules>["pendingRead"];
  taskName: string;
}) {
  const mutations = usePlatformMutations();
  const saving = useScheduleSaving(s.id);
  const read = pendingRead(s.id);
  const checking = !!read;
  const fires = useScheduleFires(s.id);
  const latest = fires.data?.items
    .slice()
    .sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt))[0];
  const { trigger, triggerUncertain, acceptedTrigger, dismissReceipt } = useScheduleTrigger(
    s.id, !!s.desiredDeleted, read?.triggerId, mutations.triggerSchedule,
  );
  const draft = scheduleDrafts.get(s.id);
  const edited = !s.desiredDeleted && !!draft && scheduleConfigKey(draft.value) !== scheduleConfigKey(s);
  useEffect(() => {
    if (draft && !edited && scheduleDrafts.get(s.id) === draft) scheduleDrafts.delete(s.id);
  }, [s.id, draft, edited]);
  const [notice, setNotice] = useScheduleSaveNotice(s);
  const [error, setError] = useState<unknown>(null);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{s.name}</CardTitle>
        <CardDescription>
          {taskName} · {s.desiredDeleted ? "正在删除" : s.syncStatus === "synced" ? s.paused ? "已暂停" : "已启用自动执行" : s.paused ? "暂停尚未确认" : "启用尚未确认"} ·{" "}
          {s.syncStatus === "synced"
            ? "已生效"
            : s.syncStatus === "failed"
              ? "修改未能生效"
              : "正在应用修改"}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="text-sm">
          {scheduleSummary(s.cron)} · {s.timeZone}
        </p>
        {checking ? (
          <p role="status" className="text-sm">尚未读到最新设置，暂时不能修改安排。</p>
        ) : s.syncErrorCode && (
          <p className="text-sm text-destructive">
            {s.desiredDeleted
              ? "删除尚未生效，之前的安排可能仍在执行。系统会继续尝试，也可以打开安排再次删除。"
              : "修改未能生效，之前的安排可能仍在执行。请打开安排核对设置后再次保存，系统也会继续尝试。"}
          </p>
        )}
        <AppliedSchedulePreview id={s.id} revision={s.revision} syncStatus={s.syncStatus} />
        <p className="text-sm">
          最近执行：{" "}
          {latest ? (
            latest.runId ? (
              <Link
                className="underline"
                to={`/runs/${encodeURIComponent(latest.runId)}`}
              >
                {scheduleFireLabel(latest.status)} ·{" "}
                {new Date(latest.scheduledAt).toLocaleString()}
              </Link>
            ) : (
              `${scheduleFireLabel(latest.status)} — 尚未生成结果`
            )
          ) : fires.isError ? (
            "暂时无法读取历史"
          ) : (
            "暂无记录"
          )}
        </p>
        <RequestError error={error} />
        {edited && <p className="text-sm">有尚未保存的修改，请先保存安排再立即执行。</p>}
        {triggerUncertain && <TriggerNotice schedule={s} />}
        {(notice || acceptedTrigger) && (
          <p role="status" className="text-sm">
            {notice || "已请求执行，打开安排可跟进结果。"}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline">
            <Link to={editorPath("/scheduled-tasks", s.id)}>
              查看 {s.name}
            </Link>
          </Button>
          <Button
            variant="outline"
            disabled={s.desiredDeleted || triggerUncertain || saving || checking}
            onClick={() => {
              dismissReceipt();
              setNotice("");
              setError(null);
              mutations.saveSchedule
                .mutateAsync({ ...s, paused: !s.paused })
                .then((saved) => {
                  setError(null);
                  setNotice(
                    saved.syncStatus !== "synced" ? "修改已保存，正在确认是否生效。请查看上方状态。" : saved.paused
                      ? "已暂停未来自动执行，当前任务继续运行。"
                      : "已恢复未来自动执行。",
                    saved,
                  );
                })
                .catch(setError);
            }}
          >
            {s.paused ? "恢复" : "暂停"}
          </Button>
          <Button
            variant="outline"
            disabled={s.desiredDeleted || edited || saving || (!triggerUncertain && checking) || mutations.triggerSchedule.isPending}
            onClick={() => {
              setNotice("");
              trigger().then(() => setError(null)).catch(setError);
            }}
          >
            {triggerUncertain && !s.desiredDeleted ? "确认执行请求" : "立即执行"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
export function SchedulesPage() {
  const schedules = usePlatformSchedules();
  const packages = usePackages();
  useReconcileUnlistedScheduleDrafts(schedules.isSuccess ? schedules.data.items : undefined, schedules.dataUpdatedAt);
  return (
    <InventoryPageShell
      pageContext={{
        title: "自动执行",
        description: "沿用业务信息，在固定时区重复执行任务",
        actions: (
          <Button asChild>
            <Link to="/scheduled-tasks/new">安排重复执行</Link>
          </Button>
        ),
      }}
    >
      <div className="flex flex-col gap-3">
        <RequestError
          error={schedules.error}
          retry={() => void schedules.refetch()}
        />
        {schedules.isPending && <InventoryStatePanel title="正在读取安排…" />}
        {schedules.data?.items.length === 0 && (
          <InventoryStatePanel
            title="暂无自动执行安排"
            description="选择任务，准备好业务信息后启用重复执行。"
          />
        )}
        {schedules.data?.items.map((s) => (
          <ScheduleRow
            key={s.id}
            schedule={s}
            pendingRead={schedules.pendingRead}
            taskName={
              packages.data?.items.find((p) => p.key === s.packageKey)
                ?.definition.workflows[s.workflowKey]?.name ||
              s.name
            }
          />
        ))}
      </div>
    </InventoryPageShell>
  );
}
