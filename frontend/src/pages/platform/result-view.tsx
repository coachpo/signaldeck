import { useDisplayMode } from "@/hooks/use-display-mode";
import { editorPath } from "@/lib/editor-path";
import { FrozenBudgetSummary } from "./budget-summary";
import { attachmentKey } from "./result-delivery";
import { ModelUsagePanel } from "./model-usage-panel";
import { ResultMetadataControls } from "./result-metadata";
import { ResultExport } from "./result-export";
import { Link, useParams, useSearchParams } from "react-router";
import { MarkdownContent } from "@/components/shared/markdown-content";
import { ExecutionDiagnostic } from "./execution-diagnostic";
import { Button } from "@/components/ui/button";
import { WorkspacePageShell } from "@/components/shared/workspace-page-shell";
import { PageContextBar } from "@/components/shared/page-context-bar";
import { InventoryStatePanel } from "@/components/shared/inventory-state-panel";
import { InlineStatePanel } from "@/components/shared/inline-state-panel";
import { ResourceStatusBadge } from "@/components/shared/resource-status-strip";
import { useRunResult } from "@/hooks/use-results";
import {
  usePlatformMutations,
  usePlatformRun,
} from "@/hooks/use-workflow-platform";
import { useTaskReuse } from "@/hooks/use-task-experience";
import type { RunResult } from "@/lib/types/result";
import { RequestError } from "./feedback";
import { resultStatusLabels, resultStatusTone, originLabels } from "./result-labels";
import { findArtifacts } from "./artifact-references";
import { runSearch } from "./result-navigation";
import { DeclaredResultSections } from "./result-sections";
import { ResultRepeat } from "./result-repeat";
import { ResultFreshness } from "./result-freshness";
import { artifactPresentation, readableArtifact } from "./result-artifact-presentation";
import { projectionState, recordedTime, withWriteWarning } from "./result-context";
import {
  ResultValue as Value,
  ResultAttachmentView as Attachment,
} from "./result-content";
export function ResultPage() {
  const { runId } = useParams();
  const query = useRunResult(runId);
  if (query.isPending) return <InventoryStatePanel title="正在加载结果…" />;
  if (!query.data)
    return (
      <RequestError error={query.error} retry={() => void query.refetch()} />
    );
  return <ResultContent key={query.data.runId} result={query.data} query={query} />;
}
function ResultContent({ result: projected, query }: { result: RunResult; query: ReturnType<typeof useRunResult> }) {
  const [search] = useSearchParams();
  const { expert } = useDisplayMode();
  const original = useTaskReuse(projected.runId);
  const snapshot = usePlatformRun(projected.runId);
  const run = snapshot.data;
  const result = withWriteWarning(projected, run);
  const checkEffects = result.contentStatus !== projected.contentStatus;
  const projection = projectionState(result, run);
  const attachments = result.attachments.map((attachment) => {
    const digest = findArtifacts(attachment.reference)[0]?.ref.digest ?? "";
    return {
      attachment,
      key: attachmentKey(attachment, digest),
      presentation: artifactPresentation(run, attachment, digest),
    };
  });
  const unverified = attachments.some(({ presentation }) => presentation?.unverified);
  const mutations = usePlatformMutations();
  const active = result.status === "queued" || result.status === "running";
  return (
    <WorkspacePageShell
      bodyAriaLabel="结果内容"
      bodyClassName="gap-4"
      contextBar={
        <PageContextBar
          title={result.title}
          description={`${originLabels[result.origin.kind] ?? "任务开始"} · ${new Date(result.createdAt).toLocaleString()}`}
          status={
            <ResourceStatusBadge
              label={resultStatusLabels[result.status] ?? "状态待确认"}
              tone={resultStatusTone(result.status)}
            />
          }
          actions={
            <div className="flex flex-wrap gap-2">
              <Button asChild variant="outline">
                <Link
                  to={`/runs${search.get("history") ? `?${search.get("history")}` : ""}`}
                >
                  全部结果
                </Link>
              </Button>
              {active && (
                <Button
                  variant="outline"
                  disabled={
                    !!result.cancelRequestedAt || mutations.cancel.isPending
                  }
                  onClick={() =>
                    void mutations.cancel
                      .mutateAsync(result.runId)
                      .catch(() => {})
                  }
                >
                  取消本次运行
                </Button>
              )}
            </div>
          }
        />
      }
    >
      <RequestError error={mutations.cancel.error} />
      <RequestError error={query.error} retry={() => void query.refetch()} />
      {projection === "checking" && snapshot.isPending && <p role="status">正在核对执行记录…</p>}
      {projection === "outdated" && !query.error && (
        <InlineStatePanel title="执行记录已有更新" description="请重新核对结果，查看最新确认的内容。">
          <Button variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>重新核对结果</Button>
        </InlineStatePanel>
      )}
      <RequestError error={original.error} retry={() => void original.refetch()} />
      {result.cancelRequestedAt && (
        <InlineStatePanel
          title={
            active
              ? "已请求取消，正在等待执行停止"
              : result.status === "cancelled"
                ? "本次运行已取消"
                : "执行已结束"
          }
          description="已经完成的保存或其他外部操作仍会保留。"
        />
      )}
      {!!result.readUnknownEvidenceIds?.length && (
        <InlineStatePanel tone="warning" title="读取结果未确认"
          description="只读调用未取得确认结果，可检查执行过程或重新运行。此读取不涉及保存。" />
      )}
      {result.contentStatus === "unknown" && (
        <InlineStatePanel
          tone="warning"
          title="保存状态待核实"
          description="服务尚未确认是否保存成功。请先检查执行过程或目标位置，避免重复保存。"
        >
          {checkEffects && (
            <Button variant="outline" disabled={query.isFetching || snapshot.isFetching}
              onClick={() => { void query.refetch(); void snapshot.refetch(); }}>
              重新核对保存状态
            </Button>
          )}
        </InlineStatePanel>
      )}
      {result.errorCode && result.status !== "cancelled" && (
        <InlineStatePanel
          tone="danger"
          title="本次任务未能完成"
        >
          <ExecutionDiagnostic code={result.errorCode} category={result.errorCategory} />
          <Button asChild variant="outline">
            <Link to={`/tasks/new?fromRun=${encodeURIComponent(result.runId)}`}>
              {["agent_budget_exceeded", "model_output_limit_exceeded", "model_output_truncated"].includes(result.errorCode ?? "") || ["budget_exceeded", "output_truncated", "output_limit"].includes(result.errorCategory ?? "") ? "调整后重新运行" : "保留输入并检查连接"}
            </Link>
          </Button>
        </InlineStatePanel>
      )}
      {result.missing.length > 0 && (
        <InlineStatePanel tone="warning" title="资料不完整">
          <ul className="list-disc pl-5">
            {result.missing.map((item) => (
              <li key={item}>
                {item}
              </li>
            ))}
          </ul>
        </InlineStatePanel>
      )}
      {result.deferredSections?.length ? (
        <InlineStatePanel title="内容保存在附件">
          {result.deferredSections.join("、")}：请阅读或下载下方附件。
        </InlineStatePanel>
      ) : null}
      {result.executionIssues?.length ? (
        <InlineStatePanel tone={result.status === "cancelled" ? "warning" : "danger"} title={result.status === "cancelled" ? "未完成的步骤" : "执行未完成"}>
          {result.executionIssues.map((issue) => <p key={issue}>{issue}</p>)}
        </InlineStatePanel>
      ) : null}
      {result.skipped?.length ? (
        <InlineStatePanel title="已跳过的分支">{result.skipped.join("、")}</InlineStatePanel>
      ) : null}
      {result.sections?.length ? (
        <DeclaredResultSections sections={result.sections} search={search} run={snapshot.data} />
      ) : result.body ? (
        <article
          aria-label="结果正文"
          className="min-w-0 rounded border border-border bg-card p-4 text-sm"
        >
          <MarkdownContent>{result.body}</MarkdownContent>
        </article>
      ) : result.receipt !== null ? (
        <section className="rounded border border-border bg-card p-4">
          <h2 className="font-semibold">保存确认</h2>
          <p>此项保存已确认。</p>
        </section>
      ) : run && result.attachments.some((attachment) => readableArtifact(run, attachment)) ? (
        <section aria-label="结果正文">
          <p>正文保存在附件中，请选择阅读或下载。</p>
        </section>
      ) : projection !== "current" || (attachments.length > 0 && (!run || unverified)) ? null : (
        <InventoryStatePanel
          title={
            active
              ? result.status === "queued"
                ? "任务已接收，正在等待开始"
                : "正在处理，结果会自动更新"
              : "尚无可阅读的正文或保存回执"
          }
          description={
            result.contentStatus === "unknown"
              ? "保存状态仍需核实。"
              : "这里保留本次运行的真实状态和记录。"
          }
        />
      )}
      {!result.attachments.length && <RequestError error={snapshot.error} retry={() => void snapshot.refetch()} />}
      <ResultExport result={result} run={snapshot.data} pendingRun={!snapshot.data} />
      <ResultMetadataControls runId={result.runId} />
      <section className="grid gap-4 border-y border-border py-4 sm:grid-cols-2">
        <div>
          <h2 className="mb-2 font-semibold">来源与时间</h2>
          <p className="text-sm">数据时间：{result.dataTime ?? "未提供"}</p>
          <p className="text-sm">
            完成时间：
            {result.finishedAt
              ? new Date(result.finishedAt).toLocaleString()
              : "尚未结束"}
          </p>
          {result.sections?.some((section) => section.kind === "sources") ? (
            <p className="text-sm text-muted-foreground">资料来源见上方内容。</p>
          ) : result.sources.length ? (
            result.sources.map((source, i) => <Value key={i} value={source} />)
          ) : (
            <p className="text-sm text-muted-foreground">未记录资料来源</p>
          )}
          {result.origin.sourceRunId && (
            <Link
              className="text-sm underline"
              to={`/runs/${encodeURIComponent(result.origin.sourceRunId)}`}
            >
              查看原始结果
            </Link>
          )}
          {result.origin.scheduleId && (
            <Link
              className="text-sm underline"
              to={editorPath("/scheduled-tasks", result.origin.scheduleId)}
            >
              查看重复安排
            </Link>
          )}
          {result.origin.scheduledAt && (
            <p className="text-sm">计划时间：{recordedTime(result.origin.scheduledAt)}</p>
          )}
          {result.freshness.map((item, i) => (
            <ResultFreshness key={i} value={item} />
          ))}
        </div>
        <div>
          <details open={expert}>
            <summary className="cursor-pointer font-semibold">本次输入</summary>
            {original.data && <Value value={original.data.parameters} schema={original.data.inputSchema} />}
          </details>
        </div>
      </section>
      {result.attachments.length > 0 && (
        <section>
          <h2 className="font-semibold">附件与保存位置</h2>
          <RequestError error={snapshot.error} retry={() => void snapshot.refetch()} />
          {run && unverified && !snapshot.error && (
            <InlineStatePanel title="附件来源待核对" description="请更新执行记录，核对后再选择阅读或导出。">
              <Button variant="outline" disabled={snapshot.isFetching} onClick={() => void snapshot.refetch()}>
                重新核对附件来源
              </Button>
            </InlineStatePanel>
          )}
          <ul>
            {attachments.map(({ attachment, key, presentation }) => (
              <Attachment
                key={key}
                attachment={attachment}
                pending={!run}
                presentation={presentation}
              />
            ))}
          </ul>
        </section>
      )}
      {snapshot.data && <FrozenBudgetSummary run={snapshot.data} />}
      <ModelUsagePanel runId={result.runId} />
      <div className="flex flex-wrap gap-2">
        {result.readUnknownEvidenceIds?.map((id) => (
          <Button key={id} asChild variant="outline">
            <Link to={`?${runSearch(search, { tab: "evidence", target: id })}`}>查看未确认的读取</Link>
          </Button>
        ))}
        {result.unknownEvidenceIds.map((id) => (
          <Button key={id} asChild variant="outline">
            <Link to={`?${runSearch(search, { tab: "evidence", target: id })}`}>
              核实未确认的操作
            </Link>
          </Button>
        ))}
        <Button asChild variant="outline">
          <Link to={`/runs/compare?${new URLSearchParams({ left: result.runId })}`}>比较两次结果</Link>
        </Button>
        <ResultRepeat result={result} run={run} original={original.data} />
        <Button asChild variant="outline">
          <Link to={`/tasks/new?fromRun=${encodeURIComponent(result.runId)}`}>
            修改输入后开始
          </Link>
        </Button>
        {original.data ? (
          <Button asChild variant="outline">
            <Link
              to="/scheduled-tasks/new"
              state={{
                scheduleInput: {
                  packageKey: original.data.packageKey,
                  workflowKey: original.data.workflowKey,
                  parameters: original.data.parameters,
                  executionOptions: original.data.executionOptions,
                  name: result.title,
                },
              }}
            >
              设置重复执行
            </Link>
          </Button>
        ) : <Button variant="outline" disabled>设置重复执行</Button>}
        <Button asChild variant="ghost">
          <Link to={`?${runSearch(search, { tab: "evidence" })}`}>
            查看执行过程
          </Link>
        </Button>
      </div>
    </WorkspacePageShell>
  );
}
