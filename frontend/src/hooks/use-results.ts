import { useState, useSyncExternalStore } from "react";
import { keepPreviousData, useQuery, useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { Preparation } from "@/lib/types/task-experience";
import { queryKeys } from "@/lib/query-keys";
import { registerRetainedWork } from "@/lib/retained-work";
import { resultsApi, rerunResult } from "@/lib/api/results";
import { isRunActive } from "./use-workflow-platform";
type PendingRerun = { launchId: string; preparation: Preparation };
type RerunOwner = { command: PendingRerun; inFlight: number; uncertain: boolean; releaseGuard?: () => void };
type AttemptResult = { id: string } | "rejected" | "uncertain";
const pendingReruns = new WeakMap<QueryClient, Map<string, RerunOwner>>();
// Only pages still observing the submitted command need its outcome.
const outcomes = new WeakMap<PendingRerun, { id: string } | null>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
function notify() {
  for (const listener of listeners) listener();
}
function readPendingRerun(runId: string): PendingRerun | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(`signaldeck:pending-rerun:${runId}`) ?? "null");
    if (!value || typeof value.launchId !== "string" || typeof value.bindingToken !== "string") return undefined;
    return { launchId: value.launchId, preparation: {
      packageKey: typeof value.packageKey === "string" ? value.packageKey : "",
      workflowKey: typeof value.workflowKey === "string" ? value.workflowKey : "",
      packageHash: typeof value.packageHash === "string" ? value.packageHash : "",
      bindingToken: value.bindingToken, ready: true, requirements: [], issues: [], changedBindings: [], previousBindings: {}, effectiveSettings: {},
    } };
  } catch { return undefined; }
}

/** Preserve the same uncertain command across navigation and refresh in this tab. */
export function usePendingResultRerun(runId: string) {
  const client = useQueryClient();
  const [observed, setObserved] = useState(() => pendingReruns.get(client)?.get(runId)?.command ?? readPendingRerun(runId));
  const outcome = useSyncExternalStore(subscribe, () => observed && outcomes.get(observed));
  return {
    pending: outcome === undefined ? observed : undefined,
    acceptedId: outcome?.id,
    beginAttempt(request: PendingRerun) {
      let commands = pendingReruns.get(client);
      if (!commands) {
        commands = new Map();
        pendingReruns.set(client, commands);
      }
      const owner: RerunOwner = commands.get(runId) ?? { command: request, inFlight: 0, uncertain: false };
      // Only a new check after every overlapping attempt has settled can
      // resolve a previously uncertain batch by a definitive refusal.
      if (!owner.inFlight) owner.uncertain = false;
      owner.inFlight++;
      commands.set(runId, owner);
      const { command } = owner;
      let memoryOnly = false;
      try { sessionStorage.setItem(`signaldeck:pending-rerun:${runId}`, JSON.stringify({
        launchId: command.launchId, bindingToken: command.preparation.bindingToken,
        packageKey: command.preparation.packageKey, workflowKey: command.preparation.workflowKey, packageHash: command.preparation.packageHash,
      })); } catch {
        memoryOnly = readPendingRerun(runId)?.launchId !== command.launchId;
      }
      owner.releaseGuard?.();
      owner.releaseGuard = registerRetainedWork(() => true, { warnOnUnload: memoryOnly });
      setObserved(command);
      return command;
    },
    settle(sent: PendingRerun, result: AttemptResult) {
      const commands = pendingReruns.get(client);
      const owner = commands?.get(runId);
      const receipt = typeof result === "string" ? null : result;
      // Another response may have already retired this launch. Its active
      // retry can still open the receipt, without touching storage again.
      if (!owner) return !!receipt && outcomes.get(sent)?.id === receipt.id;
      if (owner.command !== sent) return false;
      owner.inFlight--;
      if (result === "uncertain") owner.uncertain = true;
      // Any receipt confirms the command. A refusal describes only its own attempt.
      if (!receipt && (owner.inFlight || owner.uncertain)) return false;
      outcomes.set(sent, receipt);
      owner.releaseGuard?.();
      commands?.delete(runId);
      if (readPendingRerun(runId)?.launchId === sent.launchId) {
        try { sessionStorage.removeItem(`signaldeck:pending-rerun:${runId}`); } catch { /* Browser storage may be unavailable. */ }
      }
      notify();
      return true;
    },
  };
}
/** With `keepPrevious`, the last rows stay readable while a changed query loads (`isPlaceholderData`). */
export function useResultHistory(query: string, { keepPrevious = false } = {}) {
  return useQuery({
    queryKey: queryKeys.platform.runs.history(
      Object.fromEntries(new URLSearchParams(query)),
    ),
    queryFn: () => resultsApi.history(query),
    placeholderData: keepPrevious ? keepPreviousData : undefined,
    refetchInterval: (q) =>
      q.state.data?.items.some(isRunActive) ? 1000 : false,
  });
}
export function useRunResult(id?: string) {
  return useQuery({
    queryKey: queryKeys.platform.runs.result(id ?? ""),
    queryFn: () => resultsApi.result(id!),
    enabled: !!id,
    refetchInterval: (q) =>
      q.state.data?.status === "queued" || q.state.data?.status === "running"
        ? 1000
        : false,
  });
}

export function useResultRerun() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      launchId,
      bindingToken,
    }: {
      id: string;
      launchId: string;
      bindingToken: string;
    }) => {
      const run = await rerunResult(id, launchId, bindingToken);
      if (typeof run?.id !== "string" || !run.id) throw new Error("Missing rerun receipt");
      return run;
    },
    onSuccess: () =>
      client.invalidateQueries({ queryKey: queryKeys.platform.runs.all }),
  });
}

export function useInvalidateResultHistory() {
  const client = useQueryClient();
  return (query: string) =>
    client.invalidateQueries({
      queryKey: queryKeys.platform.runs.history(
        Object.fromEntries(new URLSearchParams(query)),
      ),
      exact: true,
      refetchType: "none",
    });
}
