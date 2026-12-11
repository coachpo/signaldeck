import { Link } from "react-router";
import type { ModelErrorCategory, ModelObservation } from "@/lib/types/workflow-platform";

const outputLimitGuidance = "模型服务返回的输出超过本次上限，已停止该处理步骤的后续调用。已发生的用量仍保留；请核对本次输出长度限制与服务支持情况后再运行。";
const modelGuidance: Record<ModelErrorCategory, string> = {
  quota: "模型服务额度不足。请检查供应商账户余额或使用额度，恢复额度后再运行。",
  authentication: "模型服务认证失败。请检查连接中保存的凭据及账户访问权限。",
  rate_limit: "模型服务限制了请求频率。请稍后再运行，或检查供应商的速率限制。",
  model: "请求的模型不可用。请核对连接中的模型名称和账户可用模型。",
  input: "模型服务不接受本次输入。请检查输入长度、格式和模型支持的请求设置。",
  output_limit: outputLimitGuidance,
  budget_exceeded: "本次助手的用量或调用次数已达到限制，已停止后续调用。请核对已发生的用量，调整限制后重新运行。",
  usage_unavailable: "无法核验用量：模型服务未报告完整计量，已停止后续调用。请检查服务的用量报告支持情况。",
  output_truncated: "回答未完整生成：模型服务报告输出被截断。请调整单次输出限制或检查模型服务的长度限制后重新运行。",
  unknown: "模型调用失败，具体原因未知。请查看执行过程并核对供应商状态。",
};
const serviceUnavailableGuidance = "所需服务尚未登记或启用。请在设置中检查服务连接与启用状态。";
const relaunchGuidance = "需要时可点击“立即执行”，或等待下次计划时间。";
const codeGuidance: Record<string, string> = {
  model_output_limit_exceeded: outputLimitGuidance,
  agent_budget_exceeded: modelGuidance.budget_exceeded,
  model_usage_unavailable: modelGuidance.usage_unavailable,
  model_output_truncated: modelGuidance.output_truncated,
  agent_deadline_exceeded: "助手执行已超过最长执行时间。请检查服务响应情况或调整时限后重新运行。",
  agent_output_invalid: "模型没有按任务要求提供可用结果。可以重试，或检查助手的结果要求。",
  package_not_found: "找不到任务定义。请检查安排使用的任务是否仍存在，并重新选择有效任务。",
  workflow_not_found: "找不到工作流。请检查安排中的任务选择。",
  resource_not_found: "缺少所需服务连接。请补齐连接后再运行。",
  model_not_found: "缺少模型连接。请在设置中补齐模型连接。",
  resource_unavailable: "所需服务连接不可用。请检查连接配置和服务状态。",
  resource_binding_changed: "服务连接的凭据在本次运行开始后已更新，本次运行不会改用新凭据。请重新运行，新的运行会使用当前保存的凭据。",
  binding_invalid: "连接设置不完整。请检查服务、账户和业务范围。",
  plugin_unavailable: serviceUnavailableGuidance,
  tool_unavailable: serviceUnavailableGuidance,
  budget_agent_unavailable: "已保存的用量与时间限制包含当前任务不再使用的助手。请恢复工作流默认设置，再按当前助手重新调整。",
  schedule_definition_invalid: "安排保存的业务信息已不符合任务当前的要求，或任务本身已无法使用。请在安排中补齐或修正业务信息后保存；仍未解决时，请到任务目录检查此任务。",
  schedule_launch_timed_out: `启动等待超时。请确认平台运行正常；${relaunchGuidance}`,
  schedule_launch_cancelled: `启动前已被取消。${relaunchGuidance}`,
  schedule_launch_failed: `平台在启动本次执行时出错。请确认平台运行正常；${relaunchGuidance}`,
};
export function ExecutionDiagnostic({ code, category, hasRun = true }: {
  code: string; category?: ModelErrorCategory | null; hasRun?: boolean;
}) {
  const message = codeGuidance[code] ?? (category ? modelGuidance[category] : code === "model_http_error"
    ? modelGuidance.unknown : undefined);
  return <div className="flex min-w-0 flex-col gap-2 text-sm">
    <p>{message ?? (hasRun
      ? "执行失败，具体原因未知。请查看执行过程，核对任务配置与服务状态后再运行。"
      : "未能启动的具体原因未知。请核对任务配置与服务状态后再运行。")}</p>

  </div>;
}
const labels = {
  not_observed: "当前连接还没有使用记录",
  succeeded: "最近使用成功",
  failed: "最近使用失败",
  unknown: "最近使用未确认",
};
export function ModelObservationDetails({ observation }: { observation?: ModelObservation | null }) {
  return <div className="flex min-w-0 flex-col gap-2 text-sm">
    <p className="text-muted-foreground">
      {labels[observation?.status ?? "not_observed"]}
      {observation?.observedAt && ` · ${new Date(observation.observedAt).toLocaleString()}`}
    </p>
    <p className="text-muted-foreground">仅反映当前连接设置下已记录的使用情况，不代表此刻一定可用。</p>
    {observation?.errorCode && <ExecutionDiagnostic code={observation.errorCode} category={observation.errorCategory} />}
    {observation?.status === "unknown" && <p>调用结果未确认，请先查看执行过程再决定是否重试。</p>}
    {observation?.runId && <Link className="underline" to={`/runs/${encodeURIComponent(observation.runId)}?${new URLSearchParams({ tab: "evidence", ...(observation.evidenceId ? { target: observation.evidenceId } : {}) })}`}>
      查看最近执行过程
    </Link>}
  </div>;
}
