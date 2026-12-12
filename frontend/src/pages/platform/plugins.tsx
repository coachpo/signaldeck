import { Checkbox } from "@/components/ui/checkbox";
import { useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { InventoryPageShell } from "@/components/shared/inventory-page-shell";
import { InventoryStatePanel } from "@/components/shared/inventory-state-panel";
import { Field, FieldGroup } from "@/components/shared/form-field";
import { Card, CardHeader, CardTitle, CardContent, CardDescription } from "@/components/ui/card";
import { ResourceStatusBadge } from "@/components/shared/resource-status-strip";
import { usePlugins, usePluginWrites, usePlatformMutations } from "@/hooks/use-workflow-platform";
import { PluginInstallation } from "@/lib/api/workflow-platform";
import type { PluginRelease } from "@/lib/types/workflow-platform";
import { PluginHealth } from "./plugin-health";
import { RequestError } from "./feedback";
import { usePluginNavigationUrl } from "./plugin-links";
import { capabilityName, pluginName } from "./connection-model";
import { registerRetainedWork } from "@/lib/retained-work";

type InstallationDraft = { installation: PluginInstallation; fileName: string; error?: unknown };
let installationDraft: InstallationDraft | null = null;
let fileRequest = 0;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function selectDraft(next: InstallationDraft | null) {
  installationDraft = next;
  for (const listener of listeners) listener();
}
registerRetainedWork(() => installationDraft !== null, { warnOnUnload: true });
function Capabilities({ release }: { release: PluginRelease }) {
  return <section className="flex flex-col gap-2 text-sm" aria-label="提供的能力">
    <h3 className="font-medium">提供的能力</h3>
    <ul className="flex flex-col gap-2">{release.tools.map((tool, index) => <li key={index} className="flex flex-wrap items-center gap-2"><span>{capabilityName(tool, index)}</span><ResourceStatusBadge label={tool.effect === "write" ? "可保存或修改资料" : "只读取资料"} /></li>)}</ul>
  </section>;
}
export function PluginsPage() {
  const pluginNavigationUrl = usePluginNavigationUrl();
  const query = usePlugins();
  const writes = usePluginWrites();
  const mutations = usePlatformMutations();
  const draft = useSyncExternalStore(subscribe, () => installationDraft);
  const [fileError, setFileError] = useState("");
  const [reviewed, setReviewed] = useState<{ draft: InstallationDraft; previous?: string } | null>(null);
  const ready = query.isSuccess && query.fetchStatus === "idle";
  const pluginId = draft?.installation.release.pluginId;
  const pending = writes.pending.find((write) => write.id === pluginId);
  const existing = query.data?.items.find((item) => item.pluginId === pluginId);
  const previous = existing?.release.artifactDigest;
  const confirmed = !!draft && reviewed?.draft === draft && reviewed.previous === previous;
  const [saved, setSaved] = useState(false);
  async function selectFile(file?: File) {
    if (!file) return;
    const request = ++fileRequest;
    setFileError(""); setSaved(false);
    try {
      const source = await file.text();
      if (request !== fileRequest) return;
      const installation = new PluginInstallation(source);
      setSaved(false); setReviewed(null);
      selectDraft({ installation, fileName: file.name });
    } catch {
      if (request === fileRequest) setFileError("无法读取这个安装文件。请选择服务提供方导出的完整连接文件；此前选择的内容仍会保留。");
    }
  }
  async function register() {
    if (!draft || draft !== installationDraft || !confirmed ||
      !writes.canStart(draft.installation.release.pluginId, query.data)) return;
    try {
      await mutations.savePlugin.mutateAsync(draft.installation);
      // Registration belongs to the reviewed file, even across a page change.
      if (installationDraft !== draft) return;
      selectDraft(null); setReviewed(null); setSaved(true);
    } catch (error) {
      if (installationDraft === draft) selectDraft({ ...draft, error });
    }
  }
  return <InventoryPageShell pageContext={{ title: "扩展服务", description: "添加独立服务，为任务提供读取和保存业务资料的能力" }}>
    <div className="flex flex-col gap-4">
      <RequestError error={query.error || (!pending && draft?.error) || mutations.enablePlugin.error} retry={query.error ? () => void query.refetch() : undefined} />
      {query.isPaused ? <InventoryStatePanel title="连接恢复后将重新核对服务" /> : query.isPending && <InventoryStatePanel title="正在读取扩展服务…" />}
      {ready && query.data.items.length === 0 && <InventoryStatePanel title="还没有扩展服务" description="使用服务提供方给你的安装文件添加服务，再选择启用。" />}
      {query.isSuccess && !query.isPaused && query.data.items.map((plugin, index) => {
        const busy = !ready || writes.pending.some((write) => write.id === plugin.pluginId);
        const pageUrl = pluginNavigationUrl(plugin.release.pageUrl);
        const name = pluginName(plugin.release);
        return <Card key={plugin.pluginId}>
          <CardHeader><CardTitle>{name}{name === "扩展服务" ? ` ${index + 1}` : ""}</CardTitle><CardDescription>{plugin.enabled ? "后续任务可以使用此服务。" : "尚未启用，任务暂时无法使用此服务。"}</CardDescription></CardHeader>
          <CardContent className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-2">
              <ResourceStatusBadge label={plugin.enabled ? "已启用" : "已停用"} />
              <Button variant="outline" disabled={busy} onClick={() => {
                if (writes.canStart(plugin.pluginId, query.data)) mutations.enablePlugin.mutate({ id: plugin.pluginId, enabled: !plugin.enabled });
              }}>{plugin.enabled ? "停用" : "启用"} {name}</Button>
              {!busy && plugin.enabled && pageUrl && <Button asChild variant="outline"><a href={pageUrl} rel="noopener noreferrer">打开服务</a></Button>}
            </div>
            <Capabilities release={plugin.release} />
            <PluginHealth health={plugin.health} />
          </CardContent>
        </Card>;
      })}
      <Card>
        <CardHeader><CardTitle>添加或更新服务</CardTitle><CardDescription>选择服务提供方导出的安装文件，核对能力后添加。文件会自动处理，无需编写配置。</CardDescription></CardHeader>
        <CardContent><FieldGroup>
          <Field label="选择安装文件"><Input type="file" aria-label="选择安装文件" accept=".json,application/json" onChange={(event) => { void selectFile(event.target.files?.[0]); event.target.value = ""; }} /></Field>
          {fileError && <p role="alert" className="text-sm text-destructive">{fileError}</p>}
          {draft && <section className="flex flex-col gap-3 rounded-md border border-ui-separator p-3" aria-label="待添加的服务">
            <p className="font-medium">{pluginName(draft.installation.release)}</p>
            <p className="text-sm">已读取 {draft.fileName}</p>
            <p className="break-all text-sm">服务所在地址：{new URL(draft.installation.release.endpoint).origin}</p>
            <Capabilities release={draft.installation.release} />
            {existing && <p className="text-sm">这会更新已有服务，并暂时停用它。已有任务保留原有设置；确认服务可用后可再次启用。</p>}
            <label className="flex items-center gap-2 text-sm"><Checkbox checked={confirmed} onCheckedChange={(checked) => setReviewed(checked === true ? { draft, previous } : null)} />我已核对服务来源和上述读取、保存能力</label>
            <div className="flex flex-wrap gap-2">
              <Button disabled={!ready || !confirmed || !!pending} onClick={() => void register()}>{pending?.installing ? "正在添加…" : existing ? "更新服务" : "添加服务"}</Button>
              <Button variant="ghost" onClick={() => { ++fileRequest; selectDraft(null); setReviewed(null); }}>放弃本次选择</Button>
            </div>
          </section>}
          {saved && <p role="status">已添加。确认服务可以使用后，点击上方“启用”。</p>}
        </FieldGroup></CardContent>
      </Card>
    </div>
  </InventoryPageShell>;
}
