import type { ScheduleConfig } from "@/lib/types/workflow-platform";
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
