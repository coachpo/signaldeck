import { useTaskDraftMutations } from "@/hooks/use-task-drafts";
import type { TaskDraft, TaskDraftWrite } from "@/lib/types/task-drafts";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ApiRequestError } from "@/lib/api-client";
import { randomUUID } from "@/lib/random-uuid";
import { UNSAFE_DataRouterContext, useLocation, useNavigate } from "react-router";
import {
  useTaskMutations,
  useTaskPreparation,
} from "@/hooks/use-task-experience";
import { useDisplayMode } from "@/hooks/use-display-mode";
import { Button } from "@/components/ui/button";
import { TextField } from "@/components/shared/form-field";
import { WorkspacePageShell } from "@/components/shared/workspace-page-shell";
import { PageContextBar } from "@/components/shared/page-context-bar";
import { RequestError } from "./feedback";
import { TaskConnections } from "./task-connections";
import { TaskBudgetControls } from "./budget-controls";
import { TaskPreparation } from "./task-preparation";
import {
  acceptDraftSave, beginLaunch, draftForEditor, forgetDraft, observeDraft, pendingLaunch, rememberDraft,
  type DraftRelease, type LaunchOutcome, type LocalDraft,
} from "./task-draft-session";
import { LaunchInputs } from "./launch-inputs";
import {
  inputFieldLabel,
  suggestedName,
} from "./task-catalog";
import type { AgentDefinition, ExecutionOptions, Json, JsonObject, WorkflowDefinition } from "@/lib/types/workflow-platform";
import type { ReuseInput, TaskPreset } from "@/lib/types/task-experience";
import { inputValueIssues } from "@/lib/platform-authoring/schema/input-values";

export function TaskForm({
  formKey,
  onAccepted,
  packageKey,
  workflowKey,
  packageHash,
  schema,
  workflow,
  agents,
  initial,
  historical,
  preset,
  restored,
  initialLaunchId,
}: {
  formKey: string;
  onAccepted: (runId: string) => void;
  packageKey: string;
  workflowKey: string;
  packageHash: string;
  schema: JsonObject;
  workflow?: WorkflowDefinition;
  agents?: Record<string, AgentDefinition>;
  initial: Json;
  historical?: ReuseInput;
  preset?: TaskPreset;
  restored?: TaskDraft;
  initialLaunchId: string;
}) {
  const descriptor = { title: workflow?.name || workflowKey, description: workflow?.description };
  const { expert } = useDisplayMode();
  const navigate = useNavigate();
  const location = useLocation();
  // Read live navigation at receipt time: lazy destinations keep the old
  // form mounted. Declarative routers have only a committed location.
  const router = useContext(UNSAFE_DataRouterContext)?.router;
  const activePage = useRef<typeof location | null>(null);
  useLayoutEffect(() => {
    activePage.current = location;
    return () => { activePage.current = null; };
  }, [location]);
  function ownsRedirect(recoveryPath?: string) {
    if (!activePage.current) return false;
    const pending = router?.state.navigation.location;
    const page = pending ?? router?.state.location ?? activePage.current;
    if (!pending && page.key === location.key) return true;
    // The pending PUT can move this same submission to its recovery URL.
    return recoveryPath === page.pathname + page.search && page.state?.taskFormKey === formKey;
  }
  const mutations = useTaskMutations();
  const draftMutations = useTaskDraftMutations();
  // Draft ids are caller-defined and can match "new", a preset or a source run.
  const source = restored ? `draft:${restored.id}`
    : historical ? `run:${historical.sourceRunId}`
    : preset ? `preset:${preset.id}` : "new";
  const draftKey = `${packageKey}/${workflowKey}/${packageHash}/${source}`;
  const [draft, setDraft] = useState<LocalDraft>(
    () =>
      draftForEditor(draftKey, restored) ?? {
        parameters: initial,
        executionOptions: restored?.executionOptions ?? historical?.executionOptions ?? preset?.executionOptions,
        hasParameters: restored?.hasParameters ?? true,
        launchId: restored?.launchId ?? initialLaunchId,
        serverId: restored?.id ?? randomUUID(),
        serverRevision: restored?.revision ?? 0,
        jsonText: restored?.jsonText ?? null,
        name: restored?.pending ? restored.name : undefined,
        uncertain: restored?.pending ?? false,
        prepared: restored?.pending ? { packageKey, workflowKey, packageHash, ready: true, bindingToken: restored.bindingToken, requirements: [], issues: [], changedBindings: [], previousBindings: {}, effectiveSettings: {} } : null,
      },
  );
  useLayoutEffect(() => observeDraft(draftKey, draft, setDraft), [draftKey, draft]);
  const [dirty, setDirty] = useState(draft.jsonText !== null && draft.jsonText !== undefined);
  const draftChanged = draft.changed ?? false;
  const [draftNotice, setDraftNotice] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [name, setName] = useState(draft.name ?? restored?.name ?? preset?.name ?? "");
  const savedName = name.trim() || suggestedName(descriptor.title, 160) || workflowKey;
  const nameTooLong = [...savedName].length > 160;
  const [saved, setSaved] = useState(false);
  const uncertain = draft.uncertain ?? false;
  // Only the server can settle an already submitted command if input rules have changed.
  const retryPending = uncertain && draft.hasParameters !== false;
  const [initialRevision] = useState(packageHash);
  const launchInFlight = useRef(false);
  const [joining, setJoining] = useState(() => pendingLaunch(draft));
  const [launchBusy, setLaunchBusy] = useState(!!joining);
  useEffect(() => {
    if (!joining) return;
    let active = true;
    void joining.then((outcome) => {
      if (!active) return;
      if ("runId" in outcome) {
        onAccepted(outcome.runId);
      } else {
        setDraft(outcome.draft);
        setError(outcome.error);
        setLaunchBusy(false);
        setJoining(undefined);
      }
    });
    return () => { active = false; };
  }, [joining, onAccepted]);
  const formBusy = uncertain || launchBusy || draftMutations.save.isPending || mutations.savePreset.isPending;
  const parameters = draft.parameters;
  function change(value: Json) {
    const next = { ...draft, parameters: value, hasParameters: true, jsonText: null, uncertain: false, prepared: null, changed: true };
    setDraft(next);
    rememberDraft(draftKey, next);
    setSaved(false);
    setErrors({});
  }
  function changeBudget(executionOptions: ExecutionOptions) {
    const next = { ...draft, executionOptions, prepared: null, changed: true };
    setDraft(next); rememberDraft(draftKey, next);
    setSaved(false);
  }
  const body = {
    packageKey,
    workflowKey,
    parameters,
    executionOptions: draft.executionOptions,
    revisionHash: uncertain && draft.prepared ? draft.prepared.packageHash : packageHash,
    ...((restored?.sourceRunId ?? historical?.sourceRunId) ? { sourceRunId: restored?.sourceRunId ?? historical?.sourceRunId } : {}),
  };
  function changeName(value: string) {
    setName(value);
    setDraft((current) => {
      const next = { ...current, name: value, changed: true };
      rememberDraft(draftKey, next);
      return next;
    });
  }
  function validationErrors() {
    const issues = inputValueIssues(schema, parameters, "任务信息");
    if (draft.hasParameters === false) return { parameters: "请填写任务信息，或恢复之前保留的输入。" };
    return {
      ...Object.fromEntries(issues.map((i) => [["parameters", ...i.path].join("."), i.message])),
    };
  }
  const preparation = useTaskPreparation(body, !dirty && !uncertain && Object.keys(validationErrors()).length === 0);
  const prepared = uncertain ? draft.prepared : preparation.data;
  function validate() {
    const allErrors = validationErrors();
    setErrors(allErrors);
    return Object.keys(allErrors).length === 0;
  }
  async function prepare() {
    if (!validate()) return;
    try {
      setError(null);
      await preparation.refetch({ throwOnError: true });
    } catch (e) {
      setError(e);
    }
  }
  function draftPayload(pending = uncertain, token = draft.prepared?.bindingToken ?? null): TaskDraftWrite & { id: string } {
    return {
      id: draft.serverId, revision: draft.serverRevision,
      name: uncertain && draft.name !== undefined ? draft.name : savedName,
      packageKey, workflowKey, packageHash,
      sourceRunId: restored?.sourceRunId ?? historical?.sourceRunId ?? null,
      hasParameters: draft.hasParameters ?? true, parameters,
      executionOptions: draft.executionOptions,
      jsonText: draft.jsonText ?? null, launchId: draft.launchId, pending,
      bindingToken: pending ? token : null,
    };
  }
  async function persistDraft(asCopy = false) {
    try {
      setError(null);
      const savedDraft = await draftMutations.save.mutateAsync({ ...draftPayload(), ...(asCopy ? { id: randomUUID(), revision: 0, launchId: randomUUID() } : {}) });
      const next = { ...draft, serverId: savedDraft.id, serverRevision: savedDraft.revision, launchId: savedDraft.launchId, name, changed: false };
      if (!acceptDraftSave(draftKey, draft, next, setDraft)) return;
      setDraftNotice("草稿已保存，可以关闭页面后继续填写。");
      if (ownsRedirect()) {
        navigate(`/tasks/new?draftId=${encodeURIComponent(savedDraft.id)}`, { replace: true, state: { taskFormKey: formKey, taskFormContext: `${packageKey}/${workflowKey}` } });
      }
    } catch (e) { setError(e); }
  }
  async function deleteDraft() {
    try {
      await draftMutations.remove.mutateAsync({ id: draft.serverId, revision: draft.serverRevision });
      forgetDraft(draft.serverId);
      if (ownsRedirect()) navigate("/tasks");
    } catch (e) { setError(e); }
  }
  async function releaseDraft(pending: LocalDraft, release: DraftRelease, settle: (result: LaunchOutcome) => void) {
    // The POST was refused. Only this exact PUT is safe to repeat, including
    // when the first release committed but its receipt never arrived.
    const locked = { ...pending, release };
    rememberDraft(draftKey, locked);
    setDraft(locked);
    setError(null);
    let released: TaskDraft;
    try {
      released = await draftMutations.save.mutateAsync(release.request);
      if (released.pending || released.id !== pending.serverId || released.launchId !== pending.launchId)
        throw new Error("Missing draft release receipt");
    } catch (error) {
      settle({ draft: locked, error });
      setError(error);
      return;
    }
    const rejected = { ...pending, release: undefined, uncertain: false, prepared: null, serverRevision: released.revision };
    forgetDraft(released.id);
    settle({ draft: rejected, error: release.refusal });
    setDraft(rejected);
    setError(release.refusal);
    if (activePage.current && !dirty) void preparation.refetch();
  }
  async function launch() {
    if (launchInFlight.current || pendingLaunch(draft) || (!retryPending && !validate())) return;
    launchInFlight.current = true;
    setLaunchBusy(true);
    try {
      if (draft.release) {
        const settle = beginLaunch(draftKey, draft, setDraft);
        if (settle) await releaseDraft(draft, draft.release, settle);
        return;
      }
      let checked = prepared;
      if (!checked) {
        const refreshed = await preparation.refetch();
        if (!ownsRedirect()) return;
        checked = refreshed.data;
        // New binding changes need a visible review before they can be confirmed.
        if (checked?.changedBindings.length) return;
      }
      if (!checked?.ready || !checked.bindingToken) return;
      const settle = beginLaunch(draftKey, draft, setDraft);
      if (!settle) return;
      const submission = draftPayload(true, checked.bindingToken);
      // The preset can be renamed while the response is missing. Its name is
      // part of the pending draft, even when the user never edited that field.
      let pending = { ...draft, name: submission.name, uncertain: true, prepared: checked, changed: !uncertain || draftChanged };
      let receipt: TaskDraft | undefined;
      try {
        setError(null);
        // The lock starts before persistence. Only the draft receipt makes the
        // input and launch identity recoverable after a refresh.
        setDraft(pending); rememberDraft(draftKey, pending);
        receipt = await draftMutations.save.mutateAsync(submission);
        pending = { ...pending, changed: false, serverId: receipt.id, serverRevision: receipt.revision };
        setDraft(pending);
        rememberDraft(draftKey, pending);
        // A cached draft can predate this page instance. Keep the editor mounted
        // while changing its recovery URL so an in-flight command stays locked.
        const recoveryPath = `/tasks/new?draftId=${encodeURIComponent(receipt.id)}`;
        if (ownsRedirect()) {
          navigate(recoveryPath, { replace: true, state: { taskFormKey: formKey, taskFormContext: `${packageKey}/${workflowKey}` } });
        }
        const run = await mutations.launch.mutateAsync({
          ...body,
          launchId: draft.launchId,
          bindingToken: checked.bindingToken,
        });
        if (!run?.id) throw new Error("Missing launch receipt");
        forgetDraft(receipt.id);
        settle({ runId: run.id });
        if (ownsRedirect(recoveryPath)) navigate(`/runs/${encodeURIComponent(run.id)}`);
        void draftMutations.remove.mutateAsync({ id: receipt.id, revision: receipt.revision }).catch(() => undefined);
      } catch (e) {
        // A retry PUT can be refused while the original POST remains unresolved.
        // Only a launch refusal (or an initial save refusal) unlocks the input.
        const checkingEarlierLaunch = !receipt && uncertain && !draftChanged;
        if (!checkingEarlierLaunch && e instanceof ApiRequestError && e.status >= 400 && e.status < 500) {
          if (receipt) {
            await releaseDraft(pending, {
              request: { ...submission, pending: false, bindingToken: null, revision: receipt.revision },
              refusal: e,
            }, settle);
            return;
          }
          const rejected = { ...draft, uncertain: false, prepared: null, changed: draftChanged };
          settle({ draft: rejected, error: e });
          setDraft(rejected);
          forgetDraft(draft.serverId);
          // Without a receipt this attempt saved nothing, so the input lives only here.
          rememberDraft(draftKey, rejected);
          if (activePage.current && !dirty) void preparation.refetch();
        } else settle({ draft: pending, error: e });
        setError(e);
      }
    } finally {
      launchInFlight.current = false;
      setLaunchBusy(false);
    }
  }
  async function save(update: boolean, favorite = false) {
    if (!favorite && !validate()) return;
    try {
      await mutations.savePreset.mutateAsync({
        ...(update && preset ? { id: preset.id } : {}),
        name: savedName,
        packageKey,
        workflowKey,
        packageHash,
        parameters: favorite ? null : parameters,
        executionOptions: favorite ? {} : draft.executionOptions,
        hasParameters: !favorite,
        isFavorite: favorite || preset?.isFavorite || false,
        isPinned: preset?.isPinned || false,
      });
      setSaved(true);
    } catch (e) {
      setError(e);
    }
  }
  return (
    <WorkspacePageShell
      contextBar={
        <PageContextBar
          title={descriptor?.title ?? "执行任务"}
          description={
            historical
              ? "修改输入将创建一次新执行；原结果和原始定义保持不变。"
              : descriptor?.description
          }
        />
      }
    >
      <div className="flex max-w-3xl flex-col gap-5">
        <RequestError error={error || preparation.error} />
      {(restored?.needsRevalidation || initialRevision !== packageHash) && <p role="alert">此任务有新版本。草稿保留原任务版本和所有输入，请核对后继续。</p>}
        {Object.keys(errors).length > 0 && (
          <p role="alert" className="text-sm text-destructive">
            请检查以下字段：
            {Object.entries(errors)
              .map(
                ([field, message]) =>
                  `${inputFieldLabel(schema, field)}：${message.startsWith("Expected ") || message.includes("runtime input") ? "请检查此项的内容和类型。" : message}`,
              )
              .join("；")}
          </p>
        )}
        {historical && (
          <p className="text-sm text-muted-foreground">
            沿用原结果的任务版本。可以调整输入，新数据会重新获取。
          </p>
        )}
        {preset?.hasParameters && preset.needsRevalidation && (
          <p role="alert">
            该配置来自较早的任务版本。所有输入已保留，请检查本次信息后再开始。
          </p>
        )}
        <fieldset disabled={formBusy} className="min-w-0">
          <div>
            <LaunchInputs
              technical={expert}
              schema={schema}
              inputHints={workflow?.presentation?.inputHints}
              value={parameters}
              onChange={change}
              onDirtyChange={setDirty}
              initialJsonText={draft.jsonText ?? null}
              onJsonTextChange={(jsonText) => {
                setDraft(current => { const next = { ...current, jsonText, changed: true }; rememberDraft(draftKey, next); return next; });
              }}
            />
          </div>
        </fieldset>
        {workflow && agents && <TaskBudgetControls agents={agents} workflow={workflow} value={draft.executionOptions} onChange={changeBudget} disabled={formBusy} />}
        {draft.hasParameters === false && <Button variant="outline" disabled={formBusy || dirty} onClick={() => change(parameters)}>使用上述输入</Button>}
        {preparation.isFetching && !uncertain && <p role="status">正在自动核对连接与本次设置…</p>}
        {prepared && (
          <>
            <TaskPreparation preparation={prepared} />
            <TaskConnections
              requirements={prepared.requirements}
              onSaved={() => void prepare()}
            />
          </>
        )}
        <div className="flex flex-wrap gap-2">
          {(expert || dirty || !!error || !!preparation.error || !prepared?.ready) && (
            <Button
              variant="outline"
              disabled={
                dirty ||
                preparation.isFetching ||
                uncertain
              }
              onClick={() => void prepare()}
            >
              {preparation.isFetching ? "正在核对…" : "核对连接与本次设置"}
            </Button>
          )}
          {(!prepared || prepared.ready) && (
            <Button
              disabled={
                launchBusy || draftMutations.save.isPending || mutations.launch.isPending ||
                (!retryPending && (dirty || nameTooLong || preparation.isFetching || !!prepared && prepared.packageHash !== packageHash))
              }
              onClick={() => void launch()}
            >
              {launchBusy || mutations.launch.isPending
                ? draft.release ? "正在解除草稿锁定…" : draftMutations.save.isPending ? "正在保存启动请求…" : "正在提交…"
                : uncertain
                  ? "使用同一请求重试"
                  : prepared?.changedBindings.length
                    ? "确认变化并开始"
                    : "开始任务"}
            </Button>
          )}
          <Button
            variant="outline"
            disabled={formBusy || dirty}
            onClick={() =>
              navigate("/scheduled-tasks/new", {
                state: {
                  scheduleInput: {
                    packageKey,
                    workflowKey,
                    parameters,
                    executionOptions: draft.executionOptions,
                    name: descriptor?.title,
                  },
                },
              })
            }
          >
            设置重复执行
          </Button>
        </div>
        {uncertain && (
          <p role="status" className="text-sm">
            {draft.release
              ? "启动请求已被拒绝。请使用上方重试按钮确认解除草稿锁定，不会再次启动任务。"
              : draftChanged
                ? "尚未确认启动请求已保存。请勿刷新或关闭页面；保存失败时请使用同一请求重试。"
                : "任务可能已经开始。请使用上方重试按钮确认进度；不会重复创建任务，确认前已锁定输入。"}
          </p>
        )}
        <section className="flex flex-col gap-3" aria-label="任务草稿">
          <TextField label="草稿名称" disabled={formBusy} value={name} onChange={changeName} />
          {nameTooLong && <p role="alert" className="text-sm text-destructive">草稿和配置名称最多 160 个字符，请缩短后再保存或开始。</p>}
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={formBusy || nameTooLong} onClick={() => void persistDraft()}>{draftMutations.save.isPending && !launchBusy ? "正在保存草稿…" : "保存草稿"}</Button>
            {!!draft.serverRevision && <Button variant="ghost" disabled={uncertain || draftMutations.remove.isPending} onClick={() => void deleteDraft()}>删除草稿</Button>}
            {error instanceof ApiRequestError && error.code === "draft_conflict" && <>
              <Button variant="outline" disabled={formBusy || nameTooLong} onClick={() => void persistDraft(true)}>另存为新草稿</Button>
              <Button variant="outline" onClick={() => window.location.reload()}>恢复已保存草稿（舍弃本页修改）</Button>
            </>}
          </div>
          <p className="text-sm text-muted-foreground">保存草稿后，可在任务首页继续填写。保存不会启动任务；服务密钥请填写在连接设置中。</p>
          {draftChanged && !uncertain && <p role="status">有尚未保存的修改。刷新或关闭页面前，请先保存草稿。</p>}
          {draftNotice && !draftChanged && !uncertain && <p role="status">{draftNotice}</p>}
        </section>
        <details>
          <summary className="cursor-pointer text-sm font-medium">
            保存常用输入或收藏任务（可选）
          </summary>
          <div className="flex flex-col gap-3 pt-3">
            <TextField label="配置名称" disabled={formBusy} value={name} onChange={changeName} />
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={formBusy || dirty || nameTooLong}
                onClick={() => void save(false)}
              >
                保存为新配置
              </Button>
              {preset && (
                <Button
                  variant="outline"
                  disabled={formBusy || dirty || nameTooLong}
                  onClick={() => void save(true)}
                >
                  更新此配置
                </Button>
              )}
              <Button variant="ghost" disabled={formBusy || nameTooLong} onClick={() => void save(false, true)}>
                仅收藏任务，不保存输入
              </Button>
            </div>
            {saved && (
              <p role="status">
                已保存，可在任务首页找回。保存不会启动任务或创建计划。
              </p>
            )}
          </div>
        </details>
      </div>
    </WorkspacePageShell>
  );
}
