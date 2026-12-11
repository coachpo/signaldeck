import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ApiRequestError } from "@/lib/api-client";
import { workflowPlatformApi } from "@/lib/api/workflow-platform";
import { queryKeys } from "@/lib/query-keys";
import type { Schedule, ScheduleConfig } from "@/lib/types/workflow-platform";
import { registerRetainedWork } from "@/lib/retained-work";

export type ScheduleDraft = {
  value: ScheduleConfig;
  savedValue: string;
  creationUncertain: boolean;
  triggerId: string;
  triggerUncertain: boolean;
};
// Business inputs stay in the current application session, never browser storage.
export const scheduleDrafts = new Map<string, ScheduleDraft>();
export function scheduleConfigKey(value: ScheduleConfig) {
  const config = { name: value.name, packageKey: value.packageKey, workflowKey: value.workflowKey,
    parameters: value.parameters, executionOptions: value.executionOptions, cron: value.cron, timeZone: value.timeZone,
    overlapPolicy: value.overlapPolicy, catchupWindowSeconds: value.catchupWindowSeconds, paused: value.paused };
  // Stored settings come back with object keys in another order, so compare them key-sorted.
  return JSON.stringify(config, (_key, item) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]]))
    : item);
}
export const scheduleTriggerDrafts = new Map<string, string>();
registerRetainedWork(() => scheduleDrafts.size > 0 || scheduleTriggerDrafts.size > 0);
// A deleted schedule never comes back, so its changes and run request can no longer be saved or confirmed.
export function forgetSchedule(id: string) {
  scheduleDrafts.delete(id);
  scheduleTriggerDrafts.delete(id);
}

export function isScheduleNotFound(error: unknown) {
  return error instanceof ApiRequestError && error.status === 404 && error.code === "schedule_not_found";
}

export function useReconcileUnlistedScheduleDrafts(items: Schedule[] | undefined, readAt: number) {
  const client = useQueryClient();
  useEffect(() => {
    if (!items || !readAt) return;
    const retainedIds = new Set(scheduleTriggerDrafts.keys());
    for (const { value } of scheduleDrafts.values()) {
      // An unready creation identity is not evidence that a schedule ever existed.
      if (value.id) retainedIds.add(value.id);
    }
    const listedIds = new Set(items.map(({ id }) => id));
    for (const id of retainedIds) {
      if (listedIds.has(id)) continue;
      // An absent row is not a deletion; confirm using a fresh read of just that schedule.
      void client.fetchQuery({
        queryKey: queryKeys.platform.schedules.detail(id),
        queryFn: () => workflowPlatformApi.schedule(id),
        staleTime: 0,
        retry: false,
      }).then(
        (schedule) => { if (schedule.desiredDeleted) forgetSchedule(id); },
        (error: unknown) => { if (isScheduleNotFound(error)) forgetSchedule(id); },
      );
    }
  }, [client, items, readAt]);
}
