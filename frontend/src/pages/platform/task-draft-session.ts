import { registerRetainedWork } from "@/lib/retained-work";
import type { ApiRequestError } from "@/lib/api-client";
import type { TaskDraft, TaskDraftWrite } from "@/lib/types/task-drafts";
import type { Preparation } from "@/lib/types/task-experience";
import type { ExecutionOptions, Json } from "@/lib/types/workflow-platform";

export type DraftRelease = {
  request: TaskDraftWrite & { id: string };
  refusal: ApiRequestError;
};

export type LocalDraft = {
  parameters: Json;
  executionOptions?: ExecutionOptions;
  hasParameters?: boolean;
  launchId: string;
  uncertain?: boolean;
  release?: DraftRelease;
  prepared?: Preparation | null;
  jsonText?: string | null;
  serverId: string;
  serverRevision: number;
  name?: string;
  changed?: boolean;
};

const retained = new Map<string, LocalDraft>();
export const taskDrafts: ReadonlyMap<string, LocalDraft> = retained;
registerRetainedWork(() => [...retained.values()].some((draft) => draft.changed || draft.uncertain));

function warnBeforeUnload(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = "";
}

// Drafts outlive their editors. A pending launch with a server receipt is
// recoverable on reload; only changes still held exclusively here need a warning.
function syncWarning() {
  if ([...retained.values()].some((draft) => draft.changed))
    window.addEventListener("beforeunload", warnBeforeUnload);
  else window.removeEventListener("beforeunload", warnBeforeUnload);
}

export function rememberDraft(key: string, draft: LocalDraft) {
  retained.set(key, draft);
  syncWarning();
}

// A release can be outstanding under either the original task or its recovery URL.
// The server's pending flag alone cannot distinguish this from a lost launch response.
export function draftForEditor(key: string, restored?: TaskDraft) {
  const local = retained.get(key);
  const serverId = local?.serverId ?? restored?.id;
  const launchId = local?.launchId ?? restored?.launchId;
  for (const draft of retained.values()) {
    if (draft.release && draft.serverId === serverId && draft.launchId === launchId) return draft;
  }
  return local;
}

type Editor = (next: LocalDraft) => void;
const editors = new WeakMap<LocalDraft, { key: string; editor: Editor }>();

export type LaunchOutcome = { runId: string } | { draft: LocalDraft; error: unknown };
const launching = new Map<string, { launchId: string; outcome: Promise<LaunchOutcome> }>();

/** Reopened forms observe the original request rather than resubmitting its pending PUT. */
export function pendingLaunch(draft: LocalDraft) {
  const active = launching.get(draft.serverId);
  return active?.launchId === draft.launchId ? active.outcome : undefined;
}

export function beginLaunch(key: string, draft: LocalDraft, sender: Editor) {
  // Preparation can finish after the editor has been closed or replaced.
  // Until the first PUT, a stale attempt has no command to recover.
  const active = editors.get(draft);
  if (active?.key !== key || active.editor !== sender || pendingLaunch(draft)) return;
  let resolve!: (outcome: LaunchOutcome) => void;
  const outcome = new Promise<LaunchOutcome>((done) => { resolve = done; });
  launching.set(draft.serverId, { launchId: draft.launchId, outcome });
  return (result: LaunchOutcome) => {
    if (launching.get(draft.serverId)?.outcome === outcome) launching.delete(draft.serverId);
    resolve(result);
  };
}

export function observeDraft(key: string, draft: LocalDraft, editor: Editor) {
  const active = { key, editor };
  editors.set(draft, active);
  return () => { if (editors.get(draft) === active) editors.delete(draft); };
}

/** Reconcile only the submitted version. Only its original editor owns navigation. */
export function acceptDraftSave(key: string, sent: LocalDraft, saved: LocalDraft, sender: Editor) {
  const current = retained.get(key) ?? sent;
  const editor = editors.get(current)?.editor;
  if (current === sent) {
    retained.delete(key);
    syncWarning();
    if (editor === sender || saved.serverId === sent.serverId) editor?.(saved);
    return editor === sender;
  }
  // A reopened editor can make changes while the previous save is in flight.
  // Advance their base revision, but never transfer a copy's identity or
  // acknowledge edits from a different revision or pending launch.
  if (!current.uncertain && current.serverId === saved.serverId &&
    current.launchId === saved.launchId && current.serverRevision === sent.serverRevision) {
    const rebased = { ...current, serverRevision: saved.serverRevision };
    rememberDraft(key, rebased);
    editor?.(rebased);
  }
  return false;
}

// The original entry and the recovery URL can both retain the same launch.
export function forgetDraft(serverId: string) {
  for (const [key, draft] of retained) if (draft.serverId === serverId) retained.delete(key);
  syncWarning();
}
