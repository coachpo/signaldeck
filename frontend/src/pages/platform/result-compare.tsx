import { useEffect, useMemo, useState } from "react";
import { Link, useNavigation, useSearchParams } from "react-router";
import { useResultHistory, useRunResult } from "@/hooks/use-results";
import { useTaskReuse } from "@/hooks/use-task-experience";
import { useResultArtifactSelection } from "@/hooks/use-result-delivery";
import { Button } from "@/components/ui/button";
import { ChoiceField, TextField } from "@/components/shared/form-field";
import { InventoryPageShell } from "@/components/shared/inventory-page-shell";
import { MarkdownContent } from "@/components/shared/markdown-content";
import { RequestError } from "./feedback";
import { ResultValue } from "./result-content";
import { confirmedContents, readableContent, type ConfirmedContent } from "./result-delivery";
import { compareText } from "./result-diff";
import { resultStatusLabels, originLabels, contentStatusLabels } from "./result-labels";
import type { RunResult } from "@/lib/types/result";
import type { RunDetail } from "@/lib/types/workflow-platform";
import { ResultFreshness } from "./result-freshness";
import { usePlatformRun } from "@/hooks/use-workflow-platform";
import { ResultSectionSources } from "./result-sections";
import { projectionState, recordedTime, withWriteWarning } from "./result-context";

export function ResultComparePage() {
  const [search, setSearch] = useSearchParams();
  const leftId = search.get("left") ?? "";
  const rightId = search.get("right") ?? "";
  return <InventoryPageShell pageContext={{ title: "比较两次结果", description: "选择两次历史结果和需要比较的正文，查看变化。", actions: <Button asChild variant="outline"><Link to="/runs">全部结果</Link></Button> }}>
    <CompareSelection key={`selection:${leftId}:${rightId}`} left={leftId} right={rightId} onChoose={(left, right) => setSearch({ left, right })} />
    {leftId && leftId === rightId && <p>当前两侧选择的是同一次运行。</p>}
    {leftId && rightId ? <CompareResults key={`results:${leftId}:${rightId}`} leftId={leftId} rightId={rightId} /> : <p>请从下面的历史记录选择两次结果，再选择要比较的内容。</p>}
  </InventoryPageShell>;
}
function CompareSelection({ left, right, onChoose }: { left: string; right: string; onChoose: (left: string, right: string) => void }) {
  const [draftLeft, setLeft] = useState(left);
  const [draftRight, setRight] = useState(right);
  const leftResult = useRunResult(draftLeft || undefined);
  const rightResult = useRunResult(draftRight || undefined);
  return <form className="flex flex-col gap-3" onSubmit={(event) => { event.preventDefault(); if (draftLeft && draftRight) onChoose(draftLeft, draftRight); }}>
    <div className="grid min-w-0 gap-3 md:grid-cols-2">
      {([{ label: "左侧", id: draftLeft, result: leftResult }, { label: "右侧", id: draftRight, result: rightResult }]).map(({ label, id, result }) => <section key={label} className="rounded bg-ui-surface-grouped p-3" aria-label={`${label}已选结果`}>
        <h2 className="font-medium">{label}</h2>
        <p className="text-sm">{!id ? "尚未选择" : result.data ? `${result.data.title} · ${new Date(result.data.createdAt).toLocaleString()}` : result.isPending ? "正在读取所选结果…" : "所选结果暂时无法读取，请重试或选择其他结果。"}</p>
      </section>)}
    </div>
    <HistoryChoiceList onChoose={(side, id) => side === "left" ? setLeft(id) : setRight(id)} />
    <Button variant="outline" type="submit" disabled={!draftLeft || !draftRight}>比较所选结果</Button>
  </form>;
}
function HistoryChoiceList({ onChoose }: { onChoose: (side: "left" | "right", id: string) => void }) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState({ offset: 0, snapshotAt: "" });
  const search = new URLSearchParams({ q: query, limit: "10", offset: String(page.offset) });
  if (page.snapshotAt) search.set("snapshotAt", page.snapshotAt);
  const history = useResultHistory(search.toString());
  return <div className="flex flex-col gap-3">
    <TextField label="搜索结果记录" value={query} onChange={(value) => { setQuery(value); setPage({ offset: 0, snapshotAt: "" }); }} />
    <RequestError error={history.error} retry={() => void history.refetch()} />
    {history.isPending && <p>正在读取结果记录…</p>}
    {history.data && <>
      {!history.data.items.length && <p>没有符合条件的结果记录。</p>}
      <ul className="flex flex-col gap-3">
        {history.data.items.map((item) => <li key={item.id} className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 break-words text-sm">{item.title} · {resultStatusLabels[item.status]} · {new Date(item.createdAt).toLocaleString()}</p>
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={() => onChoose("left", item.id)} aria-label={`将 ${item.title} 选为左侧`}>选为左侧</Button>
            <Button type="button" variant="outline" onClick={() => onChoose("right", item.id)} aria-label={`将 ${item.title} 选为右侧`}>选为右侧</Button>
          </div>
        </li>)}
      </ul>
      <div className="flex gap-2">
        <Button type="button" variant="outline" disabled={!page.offset} onClick={() => setPage({ offset: Math.max(0, page.offset - 10), snapshotAt: history.data.snapshotAt })}>上一页结果</Button>
        <Button type="button" variant="outline" disabled={page.offset + history.data.items.length >= history.data.total} onClick={() => setPage({ offset: page.offset + 10, snapshotAt: history.data.snapshotAt })}>下一页结果</Button>
      </div>
    </>}
  </div>;
}
function useComparisonSelection(projected: RunResult | undefined, run: RunDetail | undefined, anchor: string | null) {
  const result = projected && withWriteWarning(projected, run);
  const contents = result ? confirmedContents(result, run) : [];
  const options = contents.filter((item) => (!item.artifact || run) && readableContent(item));
  const changing = result?.status === "queued" || result?.status === "running" ||
    result?.contentStatus === "unknown" || result?.readUnknownEvidenceIds?.length;
  // With mixed content the frozen workflow determines whether positions are
  // trustworthy. Remember the first source, but don't select or publish it yet.
  const [pending, setPending] = useState<{ anchor: string; source: string }>();
  if (pending && pending.anchor !== anchor) setPending(undefined);
  if (!pending && changing && !run && result?.attachments.length && anchor?.startsWith("section:")) {
    const source = contents.flatMap((item) => item.sources ?? []).find((item) => `section:${item.index}` === anchor);
    if (source) setPending({ anchor, source: source.id });
  }
  const observed = pending?.anchor === anchor ? pending.source : undefined;
  const requested = anchor ? contents.find((item) =>
    observed ? item.positions && item.aliases?.includes(observed) :
    item.id === anchor || item.aliases?.includes(anchor) || item.positions?.includes(anchor),
  ) : undefined;
  const chosen = requested && options.includes(requested) ? requested : undefined;
  // Existing links can name a position. Pin it to the observed source before
  // further confirmations reorder it, even while its selectors are unavailable.
  const position = anchor ? requested?.positions?.indexOf(anchor) ?? -1 : -1;
  const pin = observed && requested ? observed : changing && position >= 0 ? requested?.aliases?.[position] ?? requested?.id : undefined;
  const unverified = contents.some((item) => item.presentation?.unverified);
  return { result, options, chosen, pin, unverified, projection: projectionState(result, run) };
}
function CompareResults({ leftId, rightId }: { leftId: string; rightId: string }) {
  const left = useRunResult(leftId), right = useRunResult(rightId);
  const leftRun = usePlatformRun(leftId), rightRun = usePlatformRun(rightId);
  const [search, setSearch] = useSearchParams();
  const navigation = useNavigation();
  const leftArtifacts = useResultArtifactSelection(), rightArtifacts = useResultArtifactSelection();
  const leftSelection = useComparisonSelection(left.data, leftRun.data, search.get("leftSection"));
  const rightSelection = useComparisonSelection(right.data, rightRun.data, search.get("rightSection"));
  const { chosen: chosenLeft, pin: leftPin } = leftSelection;
  const { chosen: chosenRight, pin: rightPin } = rightSelection;
  useEffect(() => {
    // Replacing the query would cancel an in-flight navigation away from here.
    if (navigation.state !== "idle" || (!leftPin && !rightPin)) return;
    const next = new URLSearchParams(search);
    if (leftPin) next.set("leftSection", leftPin);
    if (rightPin) next.set("rightSection", rightPin);
    setSearch(next, { replace: true });
  }, [leftPin, rightPin, search, setSearch, navigation.state]);
  const leftText = chosenLeft?.artifact ? leftArtifacts.loaded[chosenLeft.id] : chosenLeft?.text;
  const rightText = chosenRight?.artifact ? rightArtifacts.loaded[chosenRight.id] : chosenRight?.text;
  return <>
    <div className="grid min-w-0 gap-4 lg:grid-cols-2">
      {([{ side: "left", label: "左侧", query: left, settings: leftRun, ...leftSelection, artifacts: leftArtifacts, text: leftText },
        { side: "right", label: "右侧", query: right, settings: rightRun, ...rightSelection, artifacts: rightArtifacts, text: rightText }] as const).map(({ side, label, query, settings, result, options, chosen, unverified, projection, artifacts, text }) => <section key={side} className="flex min-w-0 flex-col gap-3 rounded border border-border p-4" aria-label={`${label}结果`}>
        <h2 className="font-semibold">{label}结果</h2>
        {query.isPending && <p>正在加载结果…</p>}
        <RequestError error={query.error} retry={() => void query.refetch()} />
        {query.data && result && <>
          <ComparisonIdentity result={result} />
          {result.contentStatus !== query.data.contentStatus && (
            <Button variant="outline" disabled={query.isFetching || settings.isFetching}
              onClick={() => { void query.refetch(); void settings.refetch(); }}>
              重新核对{label}保存状态
            </Button>
          )}
          {projection === "outdated" && !query.error && <Button variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>重新核对{label}结果</Button>}
          {!!query.data.attachments.length && settings.isPending && <p>正在准备附件内容…</p>}
          <RequestError error={settings.error} retry={() => void settings.refetch()} />
          {settings.data && unverified && !settings.error && <Button variant="outline" disabled={settings.isFetching} onClick={() => void settings.refetch()}>重新核对{label}附件来源</Button>}
          {options.length ? <ChoiceField label={`${label}确认内容`} value={chosen?.id ?? ""} options={options.map((item) => ({ value: item.id, label: `${item.label}${item.artifact ? ` · 附件 ${item.artifact.sizeBytes} 字节` : ""}` }))} onChange={(value) => setSearch((previous) => { const next = new URLSearchParams(previous); next.set(`${side}Section`, value); return next; })} /> :
            projection === "current" && (!query.data.attachments.length || (settings.data && !unverified)) && <p>此运行没有可比较的确认正文。请打开原结果查看状态、附件或执行过程。</p>}
          {!chosen && options.length > 0 && !settings.isPending && search.has(`${side}Section`) && <p role="status">原先选择的内容暂时无法读取。请重新选择或查看原结果。</p>}
          {!!query.data.deferredSections?.length && <p>部分内容保存在附件中，请选择附件读取原文。</p>}
          {chosen?.artifact && text === undefined && <Button variant="outline" disabled={artifacts.pending.includes(chosen.id)} onClick={() => void artifacts.read(chosen)}>{artifacts.pending.includes(chosen.id) ? "正在读取…" : `读取${label}所选附件`}</Button>}
          {chosen && artifacts.errors[chosen.id] && <p role="alert">{artifacts.errors[chosen.id]}</p>}
          {chosen && text !== undefined && <ComparedContent item={chosen} text={text} />}
          {chosen?.sources && chosen.sources.length > 1 && <ResultSectionSources sources={chosen.sources} runId={query.data.runId} search={new URLSearchParams()} />}
        </>}
      </section>)}
    </div>
    <TextDifference leftText={leftText} rightText={rightText} />
  </>;
}
function TextDifference({ leftText, rightText }: { leftText?: string; rightText?: string }) {
  const diff = useMemo(() => leftText !== undefined && rightText !== undefined ? compareText(leftText, rightText) : null, [leftText, rightText]);
  return <section className="flex min-w-0 flex-col gap-3" aria-label="文本差异">
      <h2 className="font-semibold">文本差异</h2>
      <p className="text-sm">只比较所选确认内容的文本，不推断业务变化。两次结果的状态和时间分别保留。</p>
      {!diff ? <p>请选择两侧确认内容；附件需先显式读取。</p> : <>
        {leftText === rightText && <p>所选正文相同；两次任务的输入、设置和来源仍可能不同。</p>}
        {diff.coarse && <p>变更区域较长，按整段显示删除与新增；原文完整保留。</p>}
        <div className="flex flex-col gap-2">
          {diff.blocks.map((block, index) => <div key={index}>
            <p className="text-xs text-muted-foreground">{block.kind === "same" ? "相同" : block.kind === "removed" ? "左侧删除" : "右侧新增"}</p>
            <pre tabIndex={0} className="max-h-96 max-w-full overflow-auto rounded bg-ui-surface-inset p-3 text-xs">{block.text}</pre>
          </div>)}
        </div>
      </>}
    </section>;
}
function ComparedContent({ item, text }: { item: ConfirmedContent; text: string }) {
  return item.format === "markdown" ? <MarkdownContent>{text}</MarkdownContent> : <pre tabIndex={0} className="max-h-96 max-w-full overflow-auto rounded bg-ui-surface-inset p-3 text-xs">{text}</pre>;
}
function ComparisonIdentity({ result }: { result: RunResult }) {
  const original = useTaskReuse(result.runId);
  return <div className="flex min-w-0 flex-col gap-2 text-sm">
    <Link className="break-all underline" to={`/runs/${encodeURIComponent(result.runId)}`}>{result.title}</Link>
    <p>状态：{resultStatusLabels[result.status] ?? result.status} · 内容：{contentStatusLabels[result.contentStatus]}</p>
    {!!result.readUnknownEvidenceIds?.length && <p>读取结果未确认；当前仅比较已确认内容，该读取不涉及保存。</p>}
    {result.contentStatus === "unknown" && <p>保存状态待核实；当前仅比较已确认内容。</p>}
    {result.cancelRequestedAt && <p>已请求取消；已确认的外部操作仍会保留。</p>}
    {(result.status === "queued" || result.status === "running") && <p>执行尚未结束，确认内容可能继续更新。</p>}
    <p>来源：{originLabels[result.origin.kind]} · 数据时间：{result.dataTime ?? "未提供"}</p>
    <p>创建：{recordedTime(result.createdAt)} · 完成：{result.finishedAt ? recordedTime(result.finishedAt) : "尚未结束"}</p>
    {original.isPending && <p>正在读取本次输入…</p>}
    <RequestError error={original.error} retry={() => void original.refetch()} />
    {original.data && <>
      <details><summary className="cursor-pointer">完整输入</summary><ResultValue value={original.data.parameters} schema={original.data.inputSchema} /></details>
    </>}
    {result.missing.length > 0 && <p>缺失资料：{result.missing.join("、")}</p>}
    <details><summary className="cursor-pointer">资料来源与新鲜度</summary><ResultValue value={result.sources} />{result.freshness.map((value, index) => <ResultFreshness key={index} value={value} />)}</details>
  </div>;
}
