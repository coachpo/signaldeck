import { useEffect, useState, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ApiRequestError } from "@/lib/api-client";
import { workflowPlatformApi } from "@/lib/api/workflow-platform";
import { queryKeys } from "@/lib/query-keys";
import type { Schedule, ScheduleConfig } from "@/lib/types/workflow-platform";
import { registerRetainedWork } from "@/lib/retained-work";

export type ScheduleDraft = {
  value: ScheduleConfig;
  saved: ScheduleConfig;
  creationUncertain: boolean;
};
// Business inputs stay in the current application session, never browser storage.
export const scheduleDrafts = new Map<string, ScheduleDraft>();
// Request IDs are caller-defined and can match any serialized creation input.
export const scheduleCreationDrafts = new Map<string, ScheduleDraft>();

// Unlike a trigger receipt, a save notice describes a specific revision's
// settings. A later refresh may already be showing a different state.
export function useScheduleSaveNotice(schedule?: Schedule) {
  const [notice, setNotice] = useState<{
    message: string; id?: string; revision?: number; syncStatus?: Schedule["syncStatus"];
  }>();
  const current = notice && notice.id === schedule?.id && notice.revision === schedule?.revision &&
    notice.syncStatus === schedule?.syncStatus ? notice.message : "";
  function show(message: string, receipt?: Schedule) {
    setNotice(message ? {
      message, id: receipt?.id, revision: receipt?.revision, syncStatus: receipt?.syncStatus,
    } : undefined);
  }
  return [current, show] as const;
}

// A reopened form can still be displaying the submitted draft when the
// original POST settles. Only that draft, not its reusable slot, is confirmed.
const confirmedCreations = new WeakSet<ScheduleConfig>();
const creationListeners = new Set<() => void>();
function subscribeToCreations(listener: () => void) {
  creationListeners.add(listener);
  return () => { creationListeners.delete(listener); };
}
export function useConfirmedScheduleCreation(draft: ScheduleConfig) {
  return useSyncExternalStore(subscribeToCreations, () => confirmedCreations.has(draft));
}

// The server uses the creation request id as the schedule id. A later PATCH
// can change every editable field without changing that receipt.
export function confirmScheduleCreation(id: string) {
  for (const [key, draft] of scheduleCreationDrafts) {
    if (!draft.creationUncertain || draft.value.creationId !== id) continue;
    scheduleCreationDrafts.delete(key);
    confirmedCreations.add(draft.value);
    for (const listener of creationListeners) listener();
  }
}

function settingsKey(value: unknown) {
  // Stored settings come back with object keys in another order, so compare them key-sorted.
  return JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]]))
    : item);
}
export function scheduleCreationKey(input?: object) {
  return settingsKey(input ?? null);
}
function scheduleInputs({ packageKey, workflowKey, parameters, executionOptions }: ScheduleConfig) {
  return { packageKey, workflowKey, parameters, executionOptions };
}
export function sameScheduleInputs(left: ScheduleConfig, right: ScheduleConfig) {
  return settingsKey(scheduleInputs(left)) === settingsKey(scheduleInputs(right));
}
function settings(value: ScheduleConfig) {
  const { name, cron, timeZone, overlapPolicy, catchupWindowSeconds, paused } = value;
  return { ...scheduleInputs(value), name, cron, timeZone, overlapPolicy, catchupWindowSeconds, paused };
}
export function scheduleConfigKey(value: ScheduleConfig) {
  return settingsKey(settings(value));
}
/** Preserve local changes without resubmitting untouched fields from an older revision. */
export function rebaseScheduleDraft(value: ScheduleConfig, saved: ScheduleConfig, latest: Schedule): ScheduleConfig {
  const baseline: Record<string, unknown> = settings(saved);
  const edits = Object.entries(settings(value)).filter(
    ([field, current]) => settingsKey(current) !== settingsKey(baseline[field]),
  );
  // Inputs and limits are meaningful only for the task they were edited with,
  // even when a different task would happen to accept the same shape.
  const taskChanged = [value, latest].some(
    (item) => item.packageKey !== saved.packageKey || item.workflowKey !== saved.workflowKey,
  );
  const localTask = taskChanged && !sameScheduleInputs(value, saved) ? scheduleInputs(value) : {};
  return { ...latest, ...Object.fromEntries(edits), ...localTask };
}
type PendingTrigger = { triggerId: string; inFlight: number; uncertain: boolean };
export const scheduleTriggerDrafts = new Map<string, PendingTrigger>();
registerRetainedWork(
  () => scheduleDrafts.size > 0 || scheduleCreationDrafts.size > 0 || scheduleTriggerDrafts.size > 0,
  { warnOnUnload: true },
);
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
    for (const id of scheduleDrafts.keys()) retainedIds.add(id);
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
