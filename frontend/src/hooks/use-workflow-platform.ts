import { useEffect } from "react";
import { type Query, useIsMutating, useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiRequestError } from "@/lib/api-client";
import { workflowPlatformApi as api } from "@/lib/api/workflow-platform";
import { queryKeys } from "@/lib/query-keys";
import type {
  ExecutionOptions,
  Json,
  RunSummary,
  Schedule,
  ScheduleConfig,
} from "@/lib/types/workflow-platform";
const keys = queryKeys.platform;
const scheduleSaveKey = [...keys.schedules.all, "save"] as const;
export function isRunActive(run?: RunSummary) {
  return run?.status === "queued" || run?.status === "running";
}
export function usePackages() {
  return useQuery({
    queryKey: keys.workflowPackages.list(),
    queryFn: api.packages,
  });
}
export function usePackage(key?: string) {
  return useQuery({
    queryKey: keys.workflowPackages.detail(key ?? ""),
    queryFn: () => api.package(key!),
    enabled: !!key,
  });
}
export function usePlatformRuns() {
  return useQuery({
    queryKey: keys.runs.list(),
    queryFn: api.runs,
    refetchInterval: (q) =>
      q.state.data?.items.some(isRunActive) ? 1000 : false,
  });
}
export function usePlatformRun(id?: string) {
  return useQuery({
    queryKey: keys.runs.detail(id ?? ""),
    queryFn: () => api.run(id!),
    enabled: !!id,
    refetchInterval: (q) => (isRunActive(q.state.data) ? 1000 : false),
  });
}
export function useResources() {
  return useQuery({ queryKey: keys.resources.all, queryFn: api.resources });
}
export function usePlugins() {
  return useQuery({ queryKey: keys.plugins.all, queryFn: api.plugins });
}

const pluginWriteKey = [...keys.plugins.all, "write"] as const;
type PluginToggle = { id: string; enabled: boolean };
function pluginWrite(variables: unknown) {
  const request = variables as PluginToggle | Parameters<typeof api.savePlugin>[0];
  return "id" in request ? { id: request.id, installing: false } : { id: request.release.pluginId, installing: true };
}
export function usePluginWrites() {
  const client = useQueryClient();
  const pending = useMutationState({
    filters: { mutationKey: pluginWriteKey, status: "pending" },
    select: ({ state }) => pluginWrite(state.variables),
  });
  // Query notifications can trail a click. Check the displayed list and the
  // current write owner again before changing a plugin's release pointer.
  function canStart(id: string, displayed: Awaited<ReturnType<typeof api.plugins>> | undefined) {
    const list = client.getQueryState(keys.plugins.all);
    return list?.status === "success" && list.fetchStatus === "idle" && !list.isInvalidated &&
      list.data === displayed && !client.isMutating({
        mutationKey: pluginWriteKey, predicate: ({ state }) => pluginWrite(state.variables).id === id,
      });
  }
  return { pending, canStart };
}

function scheduleInterval(rows: Schedule[]) {
  if (rows.some((row) => row.syncStatus === "pending")) return 1000;
  return rows.some((row) => row.syncStatus === "failed") ? 5000 : false;
}

// A selected revision may outlive the other page's cache entry. Keep it with
// the displaying query, without marking its raw response as a successful GET.
const displayedSchedules = new WeakMap<Query, Map<string, Schedule>>();
function useDisplayedSchedules(entry: Query | undefined, data?: Schedule | Schedule[]) {
  useEffect(() => {
    if (!entry || !data) return;
    const rows = Array.isArray(data) ? data : [data];
    displayedSchedules.set(entry, new Map(rows.map((row) => [row.id, row])));
  }, [entry, data]);
}
function newestSchedule(entry: Query | undefined, row: Schedule, other?: Schedule) {
  const displayed = entry && displayedSchedules.get(entry)?.get(row.id);
  const latest = other && other.revision > row.revision ? other : row;
  return displayed && displayed.revision > latest.revision ? displayed : latest;
}

// Neither a failed PATCH nor a trigger receipt confirms the current definition.
// A paused or failed GET must not make an older snapshot safe to write back.
type ScheduleRead = { count: number; triggerId?: string };
type TriggerRequest = {
  id: string;
  triggerId: string;
  owner?: { current: () => boolean; accept: () => void };
};
const unconfirmed = new WeakMap<Query, Map<string, ScheduleRead>>();
function scheduleReadCheck(query?: Query) {
  // The trigger subscription can update a row before the page receives its
  // query notification. Check the latest command against the displayed data.
  const displayed = query?.state.dataUpdateCount ?? 0;
  return (id: string) => {
    const pending = query && unconfirmed.get(query)?.get(id);
    return pending && displayed <= pending.count ? pending : undefined;
  };
}

export function usePlatformSchedules() {
  const client = useQueryClient();
  const queryKey = keys.schedules.list();
  const entry = client.getQueryCache().find({ queryKey });
  function latest(row: Schedule) {
    const detail = client.getQueryData<Schedule>(keys.schedules.detail(row.id));
    return newestSchedule(entry, row, detail);
  }
  const query = useQuery({
    queryKey,
    queryFn: api.schedules,
    // A detail read can be newer than the cached list. Use that revision for
    // draft comparisons and for the complete definition sent by pause/resume.
    select: (list) => ({ ...list, items: list.items.map(latest) }),
    // TanStack passes the raw cache entry, not the selected view, to the timer.
    refetchInterval: (q) => scheduleInterval(q.state.data?.items.map(latest) ?? []),
  });
  useDisplayedSchedules(entry, query.data?.items);
  return { ...query, pendingRead: scheduleReadCheck(entry) };
}
export function usePlatformSchedule(id?: string) {
  const client = useQueryClient();
  const queryKey = keys.schedules.detail(id ?? "");
  const entry = client.getQueryCache().find({ queryKey });
  function latest(detail: Schedule) {
    const listed = client.getQueryData<{ items: Schedule[] }>(keys.schedules.list())
      ?.items.find((item) => item.id === detail.id);
    return newestSchedule(entry, detail, listed);
  }
  const query = useQuery({
    queryKey,
    queryFn: () => api.schedule(id!),
    enabled: !!id,
    // A failed save can still publish a new desired revision to the list while
    // the detail cache is inactive. Don't reopen an older copy of that revision.
    select: latest,
    // A failed read keeps the last record; once a deletion has taken effect the schedule stays gone.
    refetchInterval: (q) =>
      q.state.error instanceof ApiRequestError && q.state.error.status === 404 ? false
        : q.state.data ? scheduleInterval([latest(q.state.data)]) : false,
  });
  useDisplayedSchedules(entry, query.data);
  return { ...query, pendingRead: scheduleReadCheck(entry) };
}

export function useScheduleSaving(id: string | undefined) {
  return useIsMutating({
    mutationKey: scheduleSaveKey,
    predicate: ({ state }) => !!id && (state.variables as ScheduleConfig | undefined)?.id === id,
  }) > 0;
}
export function useScheduleFires(id: string) {
  return useQuery({
    queryKey: keys.schedules.fires(id),
    queryFn: () => api.scheduleFires(id),
    refetchInterval: (q) =>
      q.state.data?.items.some(
        (fire) => fire.status === "pending" || fire.status === "launched",
      )
        ? 1000
        : false,
  });
}
export function useArtifact(digest?: string) {
  return useQuery({
    queryKey: keys.artifacts.detail(digest ?? ""),
    queryFn: () => api.artifact(digest!),
    enabled: !!digest,
    staleTime: Infinity,
  });
}
export function usePlatformMutations() {
  const client = useQueryClient();
  // All reads that can publish a definition, including a cold archive check,
  // belong to the list or to this schedule's detail query family.
  const cancelScheduleReads = (id: string) => Promise.all([
    client.cancelQueries({ queryKey: keys.schedules.list(), exact: true }),
    client.cancelQueries({ queryKey: keys.schedules.detail(id) }),
  ]);
  function requireFreshSchedule(id: string, triggerId?: string) {
    for (const queryKey of [keys.schedules.list(), keys.schedules.detail(id)]) {
      const query = client.getQueryCache().find({ queryKey });
      if (!query?.state.data) continue;
      const pending = unconfirmed.get(query) ?? new Map<string, ScheduleRead>();
      pending.set(id, { count: query.state.dataUpdateCount, triggerId });
      unconfirmed.set(query, pending);
    }
  }
  const invalidate = (...scopes: readonly (readonly unknown[])[]) =>
    Promise.all(
      scopes.map((queryKey) => client.invalidateQueries({ queryKey })),
    );
  async function refreshPlugins() {
    // A lost response can still have moved the pointer. Retire even inactive
    // pre-write reads before letting another page act on the refreshed list.
    await client.cancelQueries({ queryKey: keys.plugins.all });
    await invalidate(keys.plugins.all, keys.resources.all);
  }
  return {
    validate: useMutation({ mutationFn: api.validate }),
    savePackage: useMutation({
      mutationFn: ({ source, key }: { source: string; key?: string }) =>
        api.savePackage(source, key),
      onSuccess: () => invalidate(keys.workflowPackages.all),
    }),
    launch: useMutation({
      mutationFn: ({
        key,
        workflowKey,
        parameters,
        launchId,
        executionOptions,
      }: {
        key: string;
        workflowKey: string;
        parameters: Json;
        launchId: string;
        executionOptions?: ExecutionOptions;
      }) => api.launch(key, workflowKey, parameters, launchId, executionOptions),
      onSuccess: () => invalidate(keys.runs.all),
    }),
    cancel: useMutation({
      mutationFn: api.cancel,
      onSuccess: () => invalidate(keys.runs.all, keys.schedules.all),
    }),
    rerun: useMutation({
      mutationFn: ({ id, launchId }: { id: string; launchId: string }) =>
        api.rerun(id, launchId),
      onSuccess: () => invalidate(keys.runs.all),
    }),
    saveResource: useMutation({
      mutationFn: api.saveResource,
      onSuccess: () => invalidate(keys.resources.all),
    }),
    savePlugin: useMutation({
      mutationKey: pluginWriteKey,
      mutationFn: api.savePlugin,
      onSettled: refreshPlugins,
    }),
    enablePlugin: useMutation({
      mutationKey: pluginWriteKey,
      mutationFn: ({ id, enabled }: PluginToggle) => api.enablePlugin(id, enabled),
      onSettled: refreshPlugins,
    }),
    // A schedule command can be stored, and later applied, even when its response fails, so
    // refresh then as well; in the background, as previews wait on an engine that may be down.
    saveSchedule: useMutation({
      mutationKey: scheduleSaveKey,
      mutationFn: api.saveSchedule,
      onSuccess: async (saved, { id }) => {
        // A creation can be found by its request ID before its POST returns.
        // That receipt confirms creation, not the settings of the now active
        // schedule. Only a GET may satisfy a subsequent trigger's read check.
        if (id) {
          await cancelScheduleReads(id);
          client.setQueryData(keys.schedules.detail(id), saved);
        }
        return invalidate(keys.schedules.all);
      },
      onError: async (_error, { id }) => {
        if (id) {
          await cancelScheduleReads(id);
          requireFreshSchedule(id);
        }
        void invalidate(keys.schedules.all);
      },
    }),
    deleteSchedule: useMutation({
      mutationFn: api.deleteSchedule,
      onSuccess: () => invalidate(keys.schedules.all, keys.runs.all),
      onError: () => void invalidate(keys.schedules.all),
    }),
    triggerSchedule: useMutation({
      mutationFn: async ({ id, triggerId }: TriggerRequest) => {
        const receipt = await api.triggerSchedule(id, triggerId);
        if (receipt.status !== "accepted" || receipt.triggerId !== triggerId)
          throw new Error("请求尚未确认，请使用同一请求重试。");
        return receipt;
      },
      onSuccess: async (_receipt, { id, triggerId, owner }) => {
        // A retry can retire this request before an earlier response arrives
        // or while reads are being cancelled. Publish the read barrier and
        // receipt together, only for the request still awaiting confirmation.
        if (owner && !owner.current()) return;
        await cancelScheduleReads(id);
        if (owner && !owner.current()) return;
        requireFreshSchedule(id, triggerId);
        owner?.accept();
        void invalidate(keys.schedules.all, keys.runs.all);
      },
      onError: (_error, { owner }) => {
        if (!owner || owner.current()) void invalidate(keys.schedules.all);
      },
    }),
  };
}
