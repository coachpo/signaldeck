import { useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Field, FieldGroup } from "@/components/shared/form-field";
import { InlineStatePanel } from "@/components/shared/inline-state-panel";
import { useResultMetadata, usePatchResultMetadata } from "@/hooks/use-result-metadata";
import type { ResultMetadata } from "@/lib/types/result-metadata";
import { ApiRequestError } from "@/lib/api-client";
import { RequestError } from "./feedback";
import { registerRetainedWork } from "@/lib/retained-work";
type NoteVersion = Pick<ResultMetadata, "note" | "revision">;
type NoteDraft = {
  note: string;
  base: NoteVersion;
  submitting?: NoteVersion;
  unconfirmed?: boolean;
  saveError?: unknown;
};
const noteDrafts = new Map<string, NoteDraft>();
const hasUnsavedNotes = () => [...noteDrafts.values()].some((draft) => draft.unconfirmed || draft.note !== draft.base.note);
registerRetainedWork(hasUnsavedNotes);
function warnBeforeUnload(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = "";
}
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function ResultMetadataControls({ runId }: { runId: string }) {
  const query = useResultMetadata(runId);
  if (query.isPending) return <p className="text-sm text-muted-foreground">正在读取个人标记…</p>;
  if (!query.data) return <RequestError error={query.error} retry={() => void query.refetch()} />;
  return <MetadataEditor key={runId} metadata={query.data} refresh={() => void query.refetch()} />;
}
function MetadataEditor({ metadata, refresh }: { metadata: ResultMetadata; refresh: () => void }) {
  const mutation = usePatchResultMetadata(metadata.runId);
  const draft = useSyncExternalStore(subscribe, () => noteDrafts.get(metadata.runId));
  const pending = mutation.isPending || !!draft?.submitting;
  function setDraft(next: NoteDraft | null) {
    if (next) noteDrafts.set(metadata.runId, next);
    else noteDrafts.delete(metadata.runId);
    // Drafts outlive their editors. A save can also settle while another result is open.
    if (hasUnsavedNotes()) window.addEventListener("beforeunload", warnBeforeUnload);
    else window.removeEventListener("beforeunload", warnBeforeUnload);
    for (const listener of listeners) listener();
  }
  async function saveNote({ note, base, unconfirmed }: NoteDraft) {
    const sent = { note, revision: base.revision };
    // A lost response can hide a committed change. Returning to the original
    // text is then another edit until a save or an explicit review confirms the base.
    setDraft({ note, base, submitting: sent, unconfirmed: unconfirmed || note !== base.note });
    const result = await mutation.mutateAsync({ expectedRevision: base.revision, note })
      .then((saved) => ({ saved }), (error: unknown) => ({ error }));
    // The editor can remount or keep receiving input while the save is in flight.
    // Only the acknowledged revision may advance the base for those edits.
    const current = noteDrafts.get(metadata.runId);
    if (current?.submitting !== sent) return;
    if ("error" in result) setDraft({ ...current, submitting: undefined, saveError: result.error });
    else setDraft(result.saved.note === current.note ? null : { note: current.note, base: result.saved });
  }
  const error = mutation.error ?? draft?.saveError;
  const conflict = error instanceof ApiRequestError && error.status === 409;
  function patch(changes: { isFavorite?: boolean; isRead?: boolean }) {
    void mutation.mutateAsync({ expectedRevision: metadata.revision, ...changes }).catch(() => {});
  }
  return <section aria-label="个人结果标记" className="flex min-w-0 flex-col gap-3 border-y border-border py-4">
    <h2 className="font-semibold">个人标记与备注</h2>
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" aria-pressed={metadata.isFavorite} disabled={pending} onClick={() => patch({ isFavorite: !metadata.isFavorite })}>
        {metadata.isFavorite ? "取消收藏" : "收藏结果"}
      </Button>
      <Button variant="outline" disabled={pending} onClick={() => patch({ isRead: !metadata.isRead })}>
        {metadata.isRead ? "标为未读" : "标为已读"}
      </Button>
      {!draft && <Button variant="outline" onClick={() => { mutation.reset(); setDraft({ note: metadata.note, base: metadata }); }}>编辑个人备注</Button>}
    </div>
    <p className="text-sm text-muted-foreground">{metadata.isRead ? "结果已读" : "结果未读"}。个人备注与执行正文分别保存；标为已读同时确认当前更新，后续状态变化仍会提示。</p>
    {metadata.note && <p className="whitespace-pre-wrap break-words text-sm">{metadata.note}</p>}
    {conflict ? <InlineStatePanel tone="warning" title="个人标记已在其他窗口更新" description="你的备注草稿仍保留。先读取最新标记，核对后再保存。">
      <Button variant="outline" onClick={refresh}>读取最新标记</Button>
    </InlineStatePanel> : <RequestError error={error} />}
    {draft && <FieldGroup>
      <Field label="个人备注" description="清空后保存可删除备注；不会修改执行结果。刷新或关闭页面前，请先保存备注。">
        <Textarea aria-label="个人备注" maxLength={20000} value={draft.note} onChange={(event) => setDraft({ ...draft, note: event.target.value })} />
      </Field>
      {!pending && draft.base.revision !== metadata.revision && <InlineStatePanel tone="warning" title="保存版本已变化" description={`最新已保存备注：${metadata.note || "（空）"}`}>
        <Button variant="outline" onClick={() => { setDraft({ note: draft.note, base: metadata }); mutation.reset(); }}>已核对，保留草稿并使用最新版本</Button>
      </InlineStatePanel>}
      <div className="flex flex-wrap gap-2">
        <Button disabled={pending || conflict || draft.base.revision !== metadata.revision} onClick={() => void saveNote(draft)}>保存个人备注</Button>
        <Button variant="outline" disabled={pending} onClick={() => { setDraft(null); mutation.reset(); }}>取消编辑</Button>
      </div>
    </FieldGroup>}
  </section>;
}

export function HistoryResultMarks({ metadata, title }: { metadata: ResultMetadata; title: string }) {
  const mutation = usePatchResultMetadata(metadata.runId);
  return <div className="flex flex-col gap-1">
    <div className="flex flex-wrap gap-1">
      <Button size="sm" variant="outline" disabled={mutation.isPending} aria-label={`${metadata.isFavorite ? "取消收藏" : "收藏"} ${title}`} onClick={() => void mutation.mutateAsync({ expectedRevision: metadata.revision, isFavorite: !metadata.isFavorite }).catch(() => {})}>{metadata.isFavorite ? "取消收藏" : "收藏"}</Button>
      <Button size="sm" variant="outline" disabled={mutation.isPending} aria-label={`${metadata.isRead ? "标为未读" : "标为已读"} ${title}`} onClick={() => void mutation.mutateAsync({ expectedRevision: metadata.revision, isRead: !metadata.isRead }).catch(() => {})}>{metadata.isRead ? "标为未读" : "标为已读"}</Button>
    </div>
    {mutation.error && <p role="alert" className="text-sm text-destructive">标记未保存，请核对最新状态后重试。</p>}
  </div>;
}
