import { Checkbox } from "@/components/ui/checkbox";
import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useNavigation } from "react-router";
import { Button } from "@/components/ui/button";
import { useResultRerun, usePendingResultRerun } from "@/hooks/use-results";
import { ApiRequestError } from "@/lib/api-client";
import { randomUUID } from "@/lib/random-uuid";
import { useTaskMutations } from "@/hooks/use-task-experience";
import type { RunResult } from "@/lib/types/result";
import type { RunDetail } from "@/lib/types/workflow-platform";
import type { ReuseInput } from "@/lib/types/task-experience";
import { writeReviewKey } from "./result-context";
import { TaskPreparation } from "./task-preparation";
import { RequestError } from "./feedback";
export function ResultRepeat({
  result,
  run,
  original,
}: {
  result: RunResult;
  run?: RunDetail;
  original?: ReuseInput;
}) {
  const command = usePendingResultRerun(result.runId);
  const [reviewed, setReviewed] = useState<string>();
  // Retrying an already submitted command never starts a different rerun.
  const review = !command.pending && result.contentStatus === "unknown" ? writeReviewKey(result, run) : undefined;
  const needsReview = review !== undefined && review !== reviewed;
  const [accepted, setAccepted] = useState<{ from: string; id: string }>();
  const task = useTaskMutations();
  const rerun = useResultRerun();
  const navigate = useNavigate();
  const location = useLocation();
  const navigation = useNavigation();
  // The initiating page owns navigation, even if a different page is now
  // observing the same command or a route is still loading.
  useEffect(() => {
    if (accepted?.from === location.key && navigation.state === "idle")
      void navigate(`/runs/${encodeURIComponent(accepted.id)}`);
  }, [accepted, location.key, navigation.state, navigate]);
  const preparation = command.pending?.preparation ?? task.prepare.data;
  const confirmed = task.prepare.isIdle && !accepted && command.acceptedId;
  async function prepare() {
    if (!original || command.pending) return;
    setReviewed(undefined);
    rerun.reset();
    await task.prepare
      .mutateAsync({
        packageKey: original.packageKey,
        workflowKey: original.workflowKey,
        parameters: original.parameters,
        executionOptions: original.executionOptions,
        revisionHash: original.packageHash,
        sourceRunId: result.runId,
      })
      .catch(() => {});
  }
  async function start() {
    if (!preparation?.bindingToken || needsReview) return;
    const sent = command.beginAttempt({ launchId: command.pending?.launchId ?? randomUUID(), preparation });
    task.prepare.reset();
    const outcome = await rerun.mutateAsync({
      id: result.runId,
      launchId: sent.launchId,
      bindingToken: preparation.bindingToken,
    }).then(
      (next) => ({ id: next.id }),
      (error: unknown) => error instanceof ApiRequestError && error.status >= 400 && error.status < 500
        ? "rejected" as const : "uncertain" as const,
    );
    if (command.settle(sent, outcome) && typeof outcome !== "string") {
      setAccepted({ from: location.key, id: outcome.id });
    }
  }
  return (
    <>
      <Button
        disabled={!original || task.prepare.isPending || rerun.isPending}
        onClick={() => void prepare()}
      >
        再运行一次
      </Button>
      {confirmed ? (
        <Button asChild variant="outline">
          <Link to={`/runs/${encodeURIComponent(confirmed)}`}>查看已确认的重跑结果</Link>
        </Button>
      ) : <RequestError error={task.prepare.error || rerun.error} />}
      {preparation && (
        <section className="basis-full flex flex-col gap-3 rounded border border-border bg-card p-4">
          <h2 className="font-semibold">确认再运行</h2>
          <p className="text-sm">
            沿用原任务版本和输入，创建独立结果；使用当前连接。原结果不会改变。
          </p>
          {command.pending && (
            <p role="status" className="text-sm">
              上次请求尚未确认。继续操作会重试同一请求与已确认的连接设置，避免重复执行。
            </p>
          )}
          <TaskPreparation preparation={preparation} />
          {!preparation.ready && (
            <Button asChild variant="outline">
              <Link
                to={`/tasks/new?fromRun=${encodeURIComponent(result.runId)}`}
              >
                保留输入并修复连接
              </Link>
            </Button>
          )}
          {!!result.readUnknownEvidenceIds?.length && <p>上次读取结果未确认，可重新读取；无需核实该读取是否保存。</p>}
          {review !== undefined && (
            <label className="flex items-start gap-2 text-sm">
              <Checkbox
                checked={!needsReview}
                onCheckedChange={(checked) => setReviewed(checked === true ? review : undefined)}
              />
              我已核实目标位置与执行过程，确认需要再次执行
            </label>
          )}
          <Button
            disabled={
              !preparation.ready ||
              !preparation.bindingToken ||
              rerun.isPending ||
              needsReview
            }
            onClick={() => void start()}
          >
            确认并开始新运行
          </Button>
        </section>
      )}
    </>
  );
}
