import { useEffect, useState, useSyncExternalStore } from "react";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import type { usePlatformMutations } from "@/hooks/use-workflow-platform";
import { ApiRequestError } from "@/lib/api-client";
import { randomUUID } from "@/lib/random-uuid";
import { forgetSchedule, scheduleTriggerDrafts } from "./schedule-drafts";

// A response can arrive after navigation, while a different page is showing the same request.
const listeners = new Set<() => void>();
const receipts = new WeakMap<QueryClient, Map<string, string>>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
function notify() {
  for (const listener of listeners) listener();
}

export function useScheduleTrigger(
  id: string,
  deleted: boolean,
  readingTrigger: string | undefined,
  mutation: ReturnType<typeof usePlatformMutations>["triggerSchedule"],
) {
  const client = useQueryClient();
  const sent = useSyncExternalStore(subscribe, () => scheduleTriggerDrafts.get(id)?.triggerId);
  const accepted = useSyncExternalStore(subscribe, () => receipts.get(client)?.get(id));
  // Keep the receipt on a new page only while it is still waiting for the
  // settings. A later visit to a settled schedule isn't a new acceptance.
  const [previousReceipt] = useState(accepted);
  // Keep the warning in this view even though deletion retires the retry identity.
  const [unresolvedAtDeletion, setUnresolvedAtDeletion] = useState(false);
  if (deleted && sent && !unresolvedAtDeletion) setUnresolvedAtDeletion(true);
  useEffect(() => {
    if (deleted) {
      forgetSchedule(id);
      receipts.get(client)?.delete(id);
    }
  }, [client, deleted, id]);

  function dismissReceipt() {
    if (receipts.get(client)?.delete(id)) notify();
  }
  async function trigger() {
    const pending = scheduleTriggerDrafts.get(id);
    const command = pending ?? { triggerId: randomUUID(), inFlight: 0, uncertain: false };
    // A check started after all overlapping attempts have settled can resolve
    // an uncertain batch. An earlier refusal only describes its own attempt.
    if (!command.inFlight) command.uncertain = false;
    command.inFlight++;
    const { triggerId } = command;
    receipts.get(client)?.delete(id);
    scheduleTriggerDrafts.set(id, command);
    notify();
    const current = () => scheduleTriggerDrafts.get(id) === command;
    function finish(confirmed: boolean) {
      if (!current()) return;
      scheduleTriggerDrafts.delete(id);
      if (confirmed) {
        const acceptedIds = receipts.get(client) ?? new Map<string, string>();
        acceptedIds.set(id, triggerId);
        receipts.set(client, acceptedIds);
      }
      notify();
      setUnresolvedAtDeletion(false);
    }
    try {
      await mutation.mutateAsync({ id, triggerId, owner: { current, accept: () => finish(true) } });
    } catch (error) {
      if (!current()) return;
      command.inFlight--;
      // A deleted schedule refuses every request; only a first-attempt 404 rules out a prior start.
      const refused = error instanceof ApiRequestError &&
        ([400, 422].includes(error.status) || (error.status === 404 && !pending));
      if (!refused) command.uncertain = true;
      if (command.inFlight) return;
      if (!command.uncertain) finish(false);
      throw error;
    }
  }
  const acceptedTrigger = !deleted && !sent && !!accepted &&
    (accepted !== previousReceipt || accepted === readingTrigger);
  return { trigger, triggerUncertain: !!sent || unresolvedAtDeletion, acceptedTrigger, dismissReceipt };
}
