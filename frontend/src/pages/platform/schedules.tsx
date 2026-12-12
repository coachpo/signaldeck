import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  confirmScheduleCreation, useConfirmedScheduleCreation, scheduleCreationDrafts, scheduleCreationKey,
  scheduleDrafts, scheduleConfigKey, sameScheduleInputs, rebaseScheduleDraft, forgetSchedule,
  isScheduleNotFound, useScheduleSaveNotice,
} from "./schedule-drafts";
import { useScheduleTrigger } from "./use-schedule-trigger";
import { Link, UNSAFE_DataRouterContext, useNavigate, useParams, useLocation } from "react-router";
import { ApiRequestError } from "@/lib/api-client";
import { randomUUID } from "@/lib/random-uuid";
import { editorPath } from "@/lib/editor-path";
import { Button } from "@/components/ui/button";
import { useDisplayMode } from "@/hooks/use-display-mode";
import {
  availableTasks,
  suggestedName,
  taskDefaults,
  taskConstraintErrors,
} from "./task-catalog";
import { TaskBudgetControls } from "./budget-controls";
import { LaunchInputs } from "./launch-inputs";
import { ScheduleTiming, AppliedSchedulePreview } from "./schedule-timing";
import { InventoryStatePanel } from "@/components/shared/inventory-state-panel";
import { WorkspacePageShell } from "@/components/shared/workspace-page-shell";
import { PageContextBar } from "@/components/shared/page-context-bar";
import {
  FieldGroup,
  TextField,
  ChoiceField,
} from "@/components/shared/form-field";
import {
  usePlatformSchedule,
  useScheduleSaving,
  usePackages,
  usePlatformMutations,
} from "@/hooks/use-workflow-platform";
import { validateLaunchValueForSchema } from "@/lib/platform-authoring/schema/launch-input-state";
import type {
  ExecutionOptions,
  Json,
  Schedule,
  ScheduleConfig,
} from "@/lib/types/workflow-platform";
import { ArchivedSchedule, ScheduleFireHistory, TriggerNotice } from "./schedule-fire-history";
import { RequestError } from "./feedback";
import { ResourceStatusBadge } from "@/components/shared/resource-status-strip";
import { ConfirmDeleteDialog } from "@/components/shared/confirm-delete-dialog";
export function SchedulePage() {
  const { scheduleId } = useParams();
  const inherited = (useLocation().state as { scheduleInput?: ScheduleInput } | null)?.scheduleInput;
  const query = usePlatformSchedule(scheduleId);
  const confirmedId = query.isSuccess && query.data?.id === scheduleId ? scheduleId : undefined;
  useEffect(() => {
    if (confirmedId) confirmScheduleCreation(confirmedId);
  }, [confirmedId]);
  if (scheduleId && query.isPending)
    return <InventoryStatePanel title="正在读取安排…" />;
  if (scheduleId && !query.data && isScheduleNotFound(query.error))
    return <ArchivedSchedule key={scheduleId} scheduleId={scheduleId} reload={query.refetch} />;
  if (scheduleId && !query.data)
    return (
      <RequestError error={query.error} retry={() => void query.refetch()} />
    );
  // Browser history can jump directly between new schedules from different
  // tasks. The mounted editor must use the same identity as its retained draft.
  const draftKey = scheduleId ?? scheduleCreationKey(inherited);
  return <ScheduleEditor key={scheduleId ? `saved:${draftKey}` : `new:${draftKey}`}
    query={query} draftKey={draftKey} inherited={inherited} />;
}
export interface ScheduleInput {
  packageKey: string;
  workflowKey: string;
  parameters: Json;
  executionOptions?: ExecutionOptions;
  name?: string;
}
function ScheduleEditor({ query, draftKey, inherited }: {
  query: ReturnType<typeof usePlatformSchedule>;
  draftKey: string;
  inherited?: ScheduleInput;
}) {
  const { data: latest, refetch: reload } = query;
  const deleted = isScheduleNotFound(query.error);
  const { timeZone } = useDisplayMode();
  const location = useLocation();
  const packages = usePackages();
  const mutations = usePlatformMutations();
  const saving = useScheduleSaving(latest?.id) || mutations.saveSchedule.isPending;
  const read = latest && query.pendingRead(latest.id);
  const checking = !!read;
  const navigate = useNavigate();
  // A lazy destination keeps this page mounted until its module loads.
  // Only the initiating page may redirect, never an editor already being left.
  const router = useContext(UNSAFE_DataRouterContext)?.router;
  const activePage = useRef<string | null>(null);
  useLayoutEffect(() => {
    activePage.current = location.key;
    return () => { activePage.current = null; };
  }, [location.key]);
  function redirectIfCurrent(path: string) {
    if (activePage.current !== location.key) return;
    if (router && (router.state.navigation.state !== "idle" || router.state.location.key !== location.key)) return;
    void navigate(path);
  }
  const drafts = latest ? scheduleDrafts : scheduleCreationDrafts;
  const restored = drafts.get(draftKey);
  const newDraft = (): ScheduleConfig => ({
    creationId: randomUUID(),
    name: inherited ? suggestedName(inherited.name ?? "", 200) || "任务自动执行" : "",
    packageKey: inherited?.packageKey ?? "",
    workflowKey: inherited?.workflowKey ?? "",
    parameters: inherited?.parameters ?? null,
    executionOptions: inherited?.executionOptions,
    cron: "0 9 * * *",
    timeZone,
    overlapPolicy: "skip",
    catchupWindowSeconds: 60,
    paused: false,
  });
  const [draft, setDraft] = useState<ScheduleConfig>(() => restored?.value ?? latest ?? newDraft());
  const [creationUncertain, setCreationUncertain] = useState(restored?.creationUncertain ?? false);
  const [baseline, setBaseline] = useState<ScheduleConfig | Schedule>(restored?.saved ?? latest ?? draft);
  const previous = "revision" in baseline ? baseline : undefined;
  const schedule = latest && previous && previous.revision > latest.revision ? previous : latest;
  // PATCH sends the full definition, including a calendar repaired in another
  // window while confirmation was pending. Never rebase onto an older cache entry.
  if (latest && (!previous || latest.revision > previous.revision)) {
    setDraft(rebaseScheduleDraft(draft, baseline, latest));
    setBaseline(latest);
  }
  const [validationMessage, setValidationMessage] = useState("");
  const [savedNotice, setSavedNotice] = useScheduleSaveNotice(schedule);
  const [parametersInvalid, setParametersInvalid] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const confirmed = useConfirmedScheduleCreation(draft);
  function resetCreation() {
    const fresh = newDraft();
    setDraft(fresh);
    setBaseline(fresh);
    setCreationUncertain(false);
    setError(null);
    setSavedNotice("上一次创建的安排已确认。现在可以填写新安排。");
  }
  if (!latest && creationUncertain && confirmed && !saving) resetCreation();
  const changed = scheduleConfigKey(draft) !== scheduleConfigKey(baseline);
  const nameTooLong = [...draft.name].length > 200;
  const deletionRequested = deleted || !!schedule?.desiredDeleted;
  const { trigger, triggerUncertain, acceptedTrigger, dismissReceipt } = useScheduleTrigger(
    schedule?.id ?? "", deletionRequested, read?.triggerId, mutations.triggerSchedule,
  );
  const controlsLocked = creationUncertain || triggerUncertain || deletionRequested || saving || checking;
  const edited = !deletionRequested && changed;
  const unsaved = !deletionRequested && (changed || creationUncertain);
  useEffect(() => {
    if (unsaved) drafts.set(draftKey, { value: draft, saved: baseline, creationUncertain });
    else drafts.delete(draftKey);
  }, [drafts, draftKey, draft, baseline, creationUncertain, unsaved]);
  if (deleted && schedule)
    return <ArchivedSchedule scheduleId={schedule.id} previouslyLoaded runUncertain={triggerUncertain} />;
  const pkg = packages.data?.items.find((p) => p.key === draft.packageKey);
  const workflow = pkg?.definition.workflows[draft.workflowKey];
  // An old input may no longer fit the task. This must not block a timing-only
  // change or confirmation of a creation already stored under the original identity.
  const checkInputs = !creationUncertain && (!schedule || !sameScheduleInputs(schedule, draft));
  const set = <K extends keyof ScheduleConfig>(
    key: K,
    value: ScheduleConfig[K],
  ) => setDraft((d) => ({ ...d, [key]: value }));
  async function save() {
    try {
      setValidationMessage("");
      if (draft.catchupWindowSeconds < 10 || !Number.isInteger(draft.catchupWindowSeconds)) { setValidationMessage("补做期限至少为 10 秒，请调整后保存。"); return; }
      if (checkInputs && workflow) {
        const businessErrors = taskConstraintErrors(workflow.inputSchema, draft.parameters);
        if (Object.keys(businessErrors).length) { setValidationMessage(Object.values(businessErrors).join("；")); return; }
        const issues = validateLaunchValueForSchema(workflow.inputSchema, draft.parameters);
        if (issues.length) { setValidationMessage("请检查业务信息中标出的内容，补齐或修正后再保存。"); return; }
      }
      dismissReceipt();
      setSavedNotice("");
      setError(null);
      if (!schedule) setCreationUncertain(true);
      const saved = await mutations.saveSchedule.mutateAsync(draft);
      if (!schedule) {
        // Even when navigation is delayed, never install a PATCH identity in
        // the creation editor. Only the matching POST can retire this draft.
        if (saved.id !== draft.creationId) throw new Error("Missing schedule creation receipt");
        confirmScheduleCreation(saved.id);
        resetCreation();
      } else {
        setDraft(saved);
        setBaseline(saved);
        setSavedNotice("安排已保存，请查看下方状态确认何时生效。", saved);
        if (drafts.get(draftKey)?.value === draft) drafts.delete(draftKey);
      }
      redirectIfCurrent(editorPath("/scheduled-tasks", saved.id));
    } catch (e) {
      if (
        e instanceof ApiRequestError &&
        [400, 404, 422].includes(e.status) &&
        e.code !== "schedule_invalid"
      )
        setCreationUncertain(false);
      setError(e);
    }
  }
  return (
    <WorkspacePageShell
      contextBar={
        <PageContextBar
          title={schedule?.name ?? "安排重复执行"}
          description={
            draft.packageKey
              ? workflow?.name || draft.name
              : "选择任务，填写业务信息，再启用自动执行。"
          }
          actions={
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={
                  (checkInputs && (!workflow || parametersInvalid)) ||
                  triggerUncertain ||
                  schedule?.desiredDeleted ||
                  !draft.name ||
                  nameTooLong ||
                  checking ||
                  saving
                }
                onClick={() => void save()}
              >
                {schedule ? "保存安排" : "启用自动执行"}
              </Button>
              {schedule && (
                <Button
                  variant="outline"
                  disabled={
                    (!triggerUncertain && (checking || !workflow || changed || parametersInvalid)) ||
                    schedule.desiredDeleted ||
                    saving ||
                    mutations.triggerSchedule.isPending
                  }
                  onClick={() => {
                    setSavedNotice("");
                    void trigger().then(() => setError(null)).catch(setError);
                  }}
                >
                  {triggerUncertain && !schedule.desiredDeleted ? "确认执行请求" : "立即执行"}
                </Button>
              )}
            </div>
          }
        />
      }
    >
      <FieldGroup>
        {query.isRefetchError
          ? <RequestError error={query.error} retry={() => void reload()} />
          : <RequestError error={error || packages.error} />}
        {validationMessage && !schedule?.desiredDeleted && <p role="alert" className="text-sm text-destructive">{validationMessage}</p>}
        {edited && <p role="status" className="text-sm">有尚未保存的修改。保存后才会用于自动执行；返回本页可继续编辑，刷新或关闭前请先保存。</p>}
        {schedule && edited && <p className="text-sm">立即执行使用已保存的安排，请先保存本次修改。</p>}
        {savedNotice && !changed && <p role="status" className="text-sm">{savedNotice}</p>}
        {triggerUncertain && schedule && <TriggerNotice schedule={schedule} />}
        {checking ? (
          <p role="status" className="text-sm">尚未读到最新设置，暂时不能修改安排。</p>
        ) : schedule && (
          <InventoryStatePanel
            title={
              <ResourceStatusBadge
                label={
                  schedule.desiredDeleted
                    ? "正在停止未来自动执行"
                    : schedule.syncStatus === "synced"
                      ? "安排已生效"
                      : schedule.syncStatus === "failed"
                        ? "安排未能生效"
                        : "正在应用安排"
                }
                tone={schedule.syncStatus === "failed" ? "danger" : "neutral"}
              />
            }
            description={
              schedule.syncStatus === "synced"
                ? schedule.paused ? "未来自动执行已暂停，当前任务继续运行。" : "将按下方确认的时间自动执行。"
                : schedule.syncStatus === "failed"
                  ? schedule.desiredDeleted
                    ? "删除尚未生效，之前的安排可能仍在执行。系统会继续尝试，也可以再次删除。"
                    : "修改尚未生效，之前的安排可能仍在执行。请核对设置后再次保存，系统也会继续尝试。"
                  : "正在应用修改，之前的安排可能仍在执行。请等待状态确认。"
            }
          />
        )}
        {acceptedTrigger && (
          <InventoryStatePanel
            title="已接受执行请求"
            description="任务正在准备开始，尚不代表任务完成。请在下方执行记录中跟进结果。"
            action={
              <Button asChild variant="outline">
                <Link to="/runs">查看结果</Link>
              </Button>
            }
          />
        )}
        {schedule && !workflow && !schedule.desiredDeleted && !triggerUncertain && (
          <InventoryStatePanel
            tone="warning"
            title="此任务已不可用"
            description="暂时不能立即执行。你仍可修改时间或暂停安排；请到任务目录检查此任务。"
          />
        )}
        {creationUncertain && (
          <p role="alert">
            尚未确认新安排是否已生效。请使用原设置再次保存，或
            <Link
              className="underline"
              to={editorPath("/scheduled-tasks", draft.creationId!)}
            >
              查看此安排的状态
            </Link>
            ；系统会沿用同一请求，避免创建重复安排。
          </p>
        )}
        <fieldset disabled={controlsLocked} className="min-w-0">
          <FieldGroup>
            <TextField
              label="安排名称"
              value={draft.name}
              onChange={(v) => set("name", v)}
            />
            {nameTooLong && <p role="alert" className="text-sm text-destructive">安排名称最多 200 个字符，请缩短后再保存。</p>}
            {!schedule && !inherited && (
              <ChoiceField
                label="选择任务"
                value={
                  draft.packageKey && draft.workflowKey
                    ? `${draft.packageKey}/${draft.workflowKey}`
                    : ""
                }
                options={availableTasks(packages.data?.items ?? []).map(
                  (task) => ({
                    value: `${task.packageKey}/${task.workflowKey}`,
                    label: task.title,
                  }),
                )}
                onChange={(value) => {
                  const task = availableTasks(packages.data?.items ?? []).find(
                    (item) =>
                      `${item.packageKey}/${item.workflowKey}` === value,
                  );
                  if (task) {
                    setDraft((current) => ({
                      ...current,
                      packageKey: task.packageKey,
                      workflowKey: task.workflowKey,
                      name: current.name || suggestedName(`${task.title} · 自动执行`, 200),
                      parameters: taskDefaults(task.workflow.inputSchema),
                      executionOptions: {},
                    }));
                    setParametersInvalid(false);
                  }
                }}
              />
            )}
            {workflow && (
              <>
                <div>
                  <LaunchInputs
                    technical={false}
                    key={`${draft.packageKey}/${draft.workflowKey}`}
                    schema={workflow.inputSchema}
                    inputHints={workflow.presentation?.inputHints}
                    value={draft.parameters}
                    onChange={(value) => set("parameters", value)}
                    onDirtyChange={setParametersInvalid}
                  />
                </div>
                {parametersInvalid && !schedule?.desiredDeleted && !creationUncertain && !triggerUncertain && (
                  <p role="alert">
                    {checkInputs
                      ? "业务信息尚未填写完成，请检查后保存安排。"
                      : "业务信息尚未填写完成。仍可修改名称、时间或暂停安排，执行前请核对业务信息。"}
                  </p>
                )}
              </>
            )}
            {workflow && pkg && <TaskBudgetControls agents={pkg.definition.agents} workflow={workflow} value={draft.executionOptions} onChange={(value) => set("executionOptions", value)} disabled={controlsLocked} />}
            <ScheduleTiming draft={draft} onChange={setDraft} />
            <p className="text-sm">
              上一次尚未结束时：{" "}
              {draft.overlapPolicy === "skip"
                ? "跳过本次执行"
                : draft.overlapPolicy === "buffer_one"
                  ? "保留一次等待执行"
                  : "允许同时执行"}
              。错过执行超过 {draft.catchupWindowSeconds} 秒不再补跑。
            </p>
            <div className="flex flex-col gap-4">
                <ChoiceField
                  label="上一次尚未结束时"
                  value={draft.overlapPolicy}
                  options={[
                    { value: "skip", label: "跳过本次执行" },
                    {
                      value: "buffer_one",
                      label: "保留一次，等待上次结束",
                    },
                    { value: "allow", label: "允许同时执行" },
                  ]}
                  onChange={(v) =>
                    set("overlapPolicy", v as ScheduleConfig["overlapPolicy"])
                  }
                />
                <TextField
                  label="错过后多久内补做（秒）"
                  type="number"
                  value={String(draft.catchupWindowSeconds)}
                  onChange={(v) => set("catchupWindowSeconds", Number(v))}
                />
            </div>
            <ChoiceField
              label="自动执行状态"
              value={draft.paused ? "paused" : "active"}
              options={[
                { value: "active", label: "启用自动执行" },
                { value: "paused", label: "暂停自动执行" },
              ]}
              onChange={(v) => set("paused", v === "paused")}
            />
            <p className="text-sm text-muted-foreground">
              暂停只停止未来自动执行，不会取消当前任务。每次执行使用当时已保存的任务和连接，已有结果保持不变。
            </p>
          </FieldGroup>
        </fieldset>
        {schedule && (
          <>
            <AppliedSchedulePreview
              id={schedule.id}
              revision={schedule.revision}
              syncStatus={schedule.syncStatus}
            />
            <ScheduleFireHistory scheduleId={schedule.id} />
            <p className="text-sm text-muted-foreground">
              每次执行均有独立记录，已有结果继续保留本次安排来源。
            </p>
            <Button variant="destructive" onClick={() => setDeleteOpen(true)}>
              删除安排
            </Button>
            <ConfirmDeleteDialog
              open={deleteOpen}
              onOpenChange={setDeleteOpen}
              title="删除这个安排？"
              description="停止未来执行，已有结果及其安排来源会保留。"
              isPending={mutations.deleteSchedule.isPending}
              onConfirm={() => {
                dismissReceipt();
                setSavedNotice("");
                return mutations.deleteSchedule
                  .mutateAsync(schedule.id)
                  .then(() => {
                    forgetSchedule(schedule.id);
                    redirectIfCurrent("/scheduled-tasks");
                  })
                  .catch(setError);
              }}
            />
          </>
        )}
      </FieldGroup>
    </WorkspacePageShell>
  );
}
