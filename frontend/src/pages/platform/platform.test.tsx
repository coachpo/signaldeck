import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseDocument, type Scalar } from "yaml";
import { PackageStructure } from "./package-structure";
import {
  parseDefinition,
  initialPackageSource,
  updateSource,
} from "@/lib/platform-authoring/package-source";
import { PackageEditorPage } from "./packages";
import { PackagesPage } from "./package-list";
import { LaunchPage } from "./launch";
import { DependencyGraph } from "./dependency-graph";
import { ArtifactValue, EvidenceTree } from "./evidence";
import { RunPage } from "./runs";
import { ResourcesPage } from "./resources";
import { PluginsPage } from "./plugins";
import { LaunchInputs } from "./launch-inputs";
import { findArtifacts } from "./artifact-references";
import { safePluginPageUrl } from "./plugin-links";
import { packageFixture, runFixture } from "./fixtures";
import type { ReactNode } from "react";
import { stubInsecureContext } from "@/test/insecure-context";
function renderPage(element: ReactNode, path = "/") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const router = createMemoryRouter(
    [
      { path: "*", element },
      { path: "/runs/:runId", element },
      { path: "/workflow-packages/:packageId", element },
    ],
    { initialEntries: [path] },
  );
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
  };
}
function response(data: unknown) {
  return new Response(JSON.stringify(data), {
    headers: { "content-type": "application/json" },
  });
}
function packageWithLargeIntegers() {
  const document = parseDocument(initialPackageSource);
  document.setIn(["agents", "assistant", "budget"], { maxTokens: 9007199254740993n, maxModelRequests: 12 });
  for (const owner of [["agents", "assistant"], ["workflows", "main"]])
    document.setIn([...owner, "inputSchema"], {
      type: "object", properties: { amount: {
        type: "integer", "x-signaldeck-schema": "signaldeck.schema/2",
        default: -9007199254740993n, examples: [9007199254740995n, 123n],
      } },
    });
  return document.toString();
}
function expectLargeIntegers(source: string) {
  const document = parseDocument(source, { intAsBigInt: true });
  expect(document.errors).toEqual([]);
  expect(document.getIn(["agents", "assistant", "budget", "maxTokens"])).toBe(9007199254740993n);
  for (const owner of [["agents", "assistant"], ["workflows", "main"]]) {
    const field = [...owner, "inputSchema", "properties", "amount"];
    expect(document.getIn([...field, "default"])).toBe(-9007199254740993n);
    expect(document.getIn([...field, "examples", 0])).toBe(9007199254740995n);
  }
}
afterEach(() => vi.unstubAllGlobals());
describe("frozen definition editing", () => {
  it("preserves exact integers through metadata, numeric and whole-assistant edits", () => {
    const changed = vi.fn<(source: string) => void>();
    const editor = (source: string) => <PackageStructure source={source} onChange={changed}
      catalog={{
        models: [{ value: "default-model", label: "测试模型" }], connections: [],
        tools: [{ value: "sample/tools/read", label: "查找资料" }],
      }} />;
    const { rerender } = render(editor(packageWithLargeIntegers()));
    const current = () => changed.mock.lastCall![0];
    fireEvent.change(screen.getByLabelText("工作流集名称"), { target: { value: "仅改名称" } });
    expectLargeIntegers(current());
    rerender(editor(current()));
    fireEvent.click(screen.getByRole("button", { name: "Assistant" }));
    fireEvent.change(screen.getByLabelText("模型处理次数数值"), { target: { value: "43" } });
    rerender(editor(current()));
    fireEvent.click(screen.getByRole("checkbox", { name: "查找资料" }));
    expectLargeIntegers(current());
    expect(parseDefinition(current()).agents.assistant).toMatchObject({
      tools: ["sample/tools/read"], budget: { maxModelRequests: 43 },
    });
  });

  it("exports edited and nested text unambiguously for readers that resolve numeric-looking strings", () => {
    const source = parseDocument(initialPackageSource);
    const name = source.getIn(["metadata", "name"], true) as Scalar;
    name.comment = " keep this comment";
    const onChange = vi.fn();
    render(<PackageStructure source={source.toString()} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("工作流集名称"), { target: { value: "3_500" } });
    const schema = {
      type: "object",
      properties: {
        "0b101": {
          type: "string", "x-signaldeck-schema": "signaldeck.schema/2",
          default: "09_10", examples: ["0b101", "2026-01-03T14:00:00Z", "1_000.0"],
        },
      },
    };
    let updated = updateSource(onChange.mock.lastCall![0], ["workflows", "main", "inputSchema"], schema);
    updated = updateSource(updated, ["agents", "assistant", "inputSchema"], schema);
    const expected = parseDefinition(updated);
    expect(expected.metadata.name).toBe("3_500");
    expect(expected.workflows.main.inputSchema).toEqual(schema);
    expect(updated).toContain("# keep this comment");
    expect(parseDocument(updated, { schema: "yaml-1.1" }).toJS()).toEqual(expected);
  });

  it("edits the same document without erasing nodes, comments or constraints", () => {
    const source = "# operator note\n" + initialPackageSource;
    const onChange = vi.fn();
    render(<PackageStructure source={source} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("工作流集名称"), { target: { value: "Changed" } });
    const next = onChange.mock.calls[0][0] as string;
    expect(next).toContain("# operator note");
    expect(parseDefinition(next).metadata.name).toBe("Changed");
    expect(parseDefinition(next).workflows).toEqual(parseDefinition(source).workflows);
  });
  it("keeps unreadable imports without silently repairing or exposing source errors", () => {
    render(<PackageStructure source="agents: [" onChange={vi.fn()} />);
    expect(screen.getByText("无法读取这份工作流")).toBeVisible();
    expect(screen.queryByLabelText("工作流集名称")).not.toBeInTheDocument();
    expect(screen.queryByText(/YAML|line|agents/)).not.toBeInTheDocument();
  });
  it("adds a workflow through controls without replacing the other sections", () => {
    const onChange = vi.fn();
    render(<PackageStructure source={initialPackageSource} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "添加任务流程" }));
    const result = parseDefinition(onChange.mock.calls[0][0]);
    expect(Object.keys(result.workflows)).toHaveLength(2);
    expect(result.agents).toEqual(parseDefinition(initialPackageSource).agents);
    expect(result.workflows.main).toEqual(parseDefinition(initialPackageSource).workflows.main);
  });
  it("adds steps, workflows and assistants over plain HTTP", () => {
    stubInsecureContext();
    const onChange = vi.fn();
    render(<PackageStructure source={initialPackageSource} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: /添加步骤$/ }));
    fireEvent.click(screen.getByRole("button", { name: "添加任务流程" }));
    fireEvent.click(screen.getByRole("button", { name: "添加助手" }));
    const [step, workflow, assistant] = onChange.mock.calls.map(([source]) => parseDefinition(source));
    const initial = parseDefinition(initialPackageSource);
    const [workflowKey] = Object.keys(initial.workflows);
    expect(Object.keys(step.workflows[workflowKey].nodes)).toEqual([...Object.keys(initial.workflows[workflowKey].nodes), expect.stringMatching(/^step-[0-9a-f]{16}$/)]);
    expect(Object.keys(workflow.workflows)).toEqual([workflowKey, expect.stringMatching(/^task-[0-9a-f]{16}$/)]);
    expect(Object.keys(assistant.agents)).toEqual([...Object.keys(initial.agents), expect.stringMatching(/^assistant-[0-9a-f]{16}$/)]);
  });
  it("uses the saved document rather than stale summary metadata", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response({ ...packageFixture, name: "Summary is stale" })));
    renderPage(<PackageEditorPage />, "/workflow-packages/example");
    expect(await screen.findByLabelText("工作流集名称")).toHaveValue(parseDefinition(packageFixture.source).metadata.name);
    expect(screen.queryByLabelText("Workflow Package YAML")).not.toBeInTheDocument();
  });
  it("names authoring services from declared titles and safe effect labels without protocol descriptions", async () => {
    const description = "includeDerived and sourceNoteIds are required in the tool protocol.";
    const tools = [
      { toolId: "example/services/search", effect: "read", description, inputSchema: { type: "object", title: "搜索我的资料" } },
      { toolId: "example/services/read", effect: "read", description, inputSchema: { type: "object", title: " " } },
      { toolId: "example/services/save", effect: "write", description, inputSchema: { type: "object" } },
      { toolId: "example/services/other", description, inputSchema: { type: "object" } },
    ];
    vi.stubGlobal("fetch", vi.fn().mockImplementation((input: string) => {
      if (String(input).endsWith("/plugins")) return Promise.resolve(response({ items: [{ enabled: true, release: { tools } }] }));
      if (String(input).endsWith("/resources")) return Promise.resolve(response({ items: [] }));
      return Promise.resolve(response(packageFixture));
    }));
    renderPage(<PackageEditorPage />, "/workflow-packages/tool-label-check");
    fireEvent.click(await screen.findByRole("button", { name: "Assistant" }));
    for (const name of ["搜索我的资料", "读取资料 2", "保存内容 3", "服务操作 4"])
      expect(await screen.findByRole("checkbox", { name })).toBeVisible();
    expect(screen.queryByText(/includeDerived|sourceNoteIds|example\/services/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("combobox", { name: "完成方式" }));
    fireEvent.click(screen.getByRole("option", { name: "直接执行服务操作" }));
    fireEvent.click(screen.getByRole("combobox", { name: "执行的服务操作" }));
    expect(screen.getByRole("option", { name: "搜索我的资料" })).toBeVisible();
    expect(screen.getByRole("option", { name: "保存内容 3" })).toBeVisible();
    expect(screen.queryByText(/includeDerived|sourceNoteIds/)).not.toBeInTheDocument();
  });
  it("blocks editing when reading the saved workflow fails and offers recovery", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: "unavailable", message: "Read unavailable", details: [] }), { status: 503, headers: { "content-type": "application/json" } })));
    renderPage(<PackageEditorPage />, "/workflow-packages/example");
    expect(await screen.findByRole("button", { name: "重试" })).toBeVisible();
    expect(screen.queryByLabelText("工作流集名称")).not.toBeInTheDocument();
    expect(screen.queryByText("Read unavailable")).not.toBeInTheDocument();
  });
});
describe("new workflow import", () => {
  it("retains the file's exact integers when importing into an existing package and saving", async () => {
    const key = "integer-import";
    const writes: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/validate-manifest") || init?.method === "PATCH") {
        const source = JSON.parse(String(init?.body)).manifestSource;
        const definition = parseDefinition(source);
        if (init?.method === "PATCH") writes.push(source);
        return response({ ...packageFixture, key, source, definition, diagnostics: [] });
      }
      if (url.endsWith("/workflow-packages/" + key)) return response({ ...packageFixture, key });
      return response({ items: [] });
    }));
    renderPage(<PackageEditorPage />, "/workflow-packages/" + key);
    fireEvent.change(await screen.findByLabelText("选择导入文件"), {
      target: { files: [new File([packageWithLargeIntegers()], "numbers.yaml")] },
    });
    fireEvent.click(await screen.findByRole("button", { name: "替换当前草稿" }));
    fireEvent.click(screen.getByRole("button", { name: "保存工作流" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(parseDefinition(writes[0]).metadata.key).toBe(key);
    expectLargeIntegers(writes[0]);
  });

  it("does not save a different workflow under the first file's update confirmation", async () => {
    const writes: string[] = [];
    let finishRead!: () => void;
    let finishList!: () => void;
    const reading = new Promise<void>((resolve) => { finishRead = resolve; });
    const listing = new Promise<void>((resolve) => { finishList = resolve; });
    let lists = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        const source = JSON.parse(String(init.body)).manifestSource;
        const definition = parseDefinition(source);
        if (url.endsWith("/validate-manifest"))
          return response({ definition, plans: packageFixture.plans, diagnostics: [] });
        writes.push(definition.metadata.key);
        return response({ ...packageFixture, key: definition.metadata.key, source, definition });
      }
      if (url.endsWith("/workflow-packages")) {
        if (lists++) await listing;
        return response({ items: [{ key: "alpha", name: "已有甲" }, { key: "beta", name: "已有乙" }] });
      }
      return response({ items: [] });
    }));
    const { client } = renderPage(<PackageEditorPage />);
    const choose = await screen.findByLabelText("选择导入文件");
    const source = (key: string) => updateSource(initialPackageSource, ["metadata"], { key, name: key });
    const select = (file: File) => fireEvent.change(choose, { target: { files: [file] } });
    select(new File([source("alpha")], "alpha.yaml"));
    fireEvent.click(await screen.findByRole("button", { name: "替换当前草稿" }));
    const second = new File([source("beta")], "beta.yaml");
    vi.spyOn(second, "text").mockImplementation(async () => { await reading; return source("beta"); });
    select(second);
    expect(choose).toBeEnabled();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "保存工作流" })); });
    finishRead();
    fireEvent.click(await screen.findByRole("button", { name: "替换当前草稿" }));
    expect(screen.getByLabelText("工作流集名称")).toHaveValue("beta");
    await act(async () => { finishList(); await listing; });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.queryByText(/对应已有的工作流「已有甲」/)).not.toBeInTheDocument();
    expect(writes).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "保存工作流" }));
    expect(await screen.findByText(/对应已有的工作流「已有乙」/)).toBeVisible();
    expect(writes).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "更新已有工作流" }));
    await waitFor(() => expect(writes).toEqual(["beta"]));
  });

  it.each(["late success", "late failure", "latest rejected"])("only confirms the last selected workflow (%s)", async (outcome) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const key = "ordered-" + outcome.replace(" ", "-");
    const incoming = (name: string) => updateSource(initialPackageSource, ["metadata", "name"], name);
    const first = new File([incoming("先选的工作流")], "first.yaml");
    vi.spyOn(first, "text").mockImplementation(async () => {
      await gate;
      if (outcome === "late failure") throw new Error("Read failed");
      return incoming("先选的工作流");
    });
    const latest = new File([outcome === "latest rejected" ? "[" : incoming("最后选择的工作流")], "latest.yaml");
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/validate-manifest")) {
        const source = JSON.parse(String(init?.body)).manifestSource;
        if (source === "[") return response({
          diagnostics: [{ code: "invalid_yaml", path: "$", message: "Invalid" }],
          definition: null, plans: null,
        });
        return response({ definition: parseDefinition(source), plans: packageFixture.plans, diagnostics: [] });
      }
      if (url.endsWith(`/workflow-packages/${key}`)) return response({ ...packageFixture, key });
      return response({ items: [] });
    }));
    const { client } = renderPage(<PackageEditorPage />, `/workflow-packages/${key}`);
    const name = await screen.findByLabelText("工作流集名称");
    fireEvent.change(name, { target: { value: "未保存的原稿" } });
    const input = screen.getByLabelText("选择导入文件");
    fireEvent.change(input, { target: { files: [first] } });
    fireEvent.change(input, { target: { files: [latest] } });
    const confirm = { name: "替换当前草稿" };
    if (outcome === "latest rejected") await screen.findByText(/无法导入，当前草稿已保留/);
    else await screen.findByRole("button", confirm);
    await act(async () => { release(); await gate; });
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(name).toHaveValue("未保存的原稿");
    if (outcome === "latest rejected") {
      expect(screen.queryByRole("button", confirm)).not.toBeInTheDocument();
      expect(screen.getByText(/无法导入，当前草稿已保留/)).toBeVisible();
    } else {
      fireEvent.click(screen.getByRole("button", confirm));
      expect(name).toHaveValue("最后选择的工作流");
      expect(screen.queryByText(/当前草稿已保留/)).not.toBeInTheDocument();
    }
  });

  it.each(["input_schema", "max_tokens", "required", "maxAttempts", "business"])("distinguishes renamed or coerced settings from business fields (%s)", async (field) => {
    const definition = structuredClone(packageFixture.definition);
    const inputSchema = { type: "object", properties: { input_schema: { type: "string", title: "业务内容" } } };
    definition.metadata.name = "导入的工作流";
    definition.agents.assistant.inputSchema = inputSchema;
    definition.workflows.main.inputSchema = inputSchema;
    definition.agents.assistant.budget = { maxTokens: 123 };
    definition.agents.assistant.resources = ["alpha", "zeta"];
    definition.workflows.main.nodes.answer.maxAttempts = 3;
    const section = { kind: "markdown" as const, label: "正文", ref: "workflow.output", required: true };
    definition.workflows.main.presentation = { version: "signaldeck.presentation/1", sections: [section] };
    const { inputSchema: input, ...workflow } = definition.workflows.main;
    const source = {
      ...definition,
      workflows: { main: {
        ...workflow,
        [field === "input_schema" ? field : "inputSchema"]: input,
        nodes: { answer: { ...workflow.nodes.answer, maxAttempts: field === "maxAttempts" ? "3" : 3 } },
        presentation: { ...workflow.presentation, sections: [{ ...section, required: field === "required" ? "true" : true }] },
      } },
      agents: { assistant: {
        ...definition.agents.assistant,
        budget: { [field === "max_tokens" ? field : "maxTokens"]: 123 },
        resources: ["zeta", "alpha", "zeta"],
      } },
    };
    const key = `checked-${field}`;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("/validate-manifest"))
        return response({ definition, plans: packageFixture.plans, diagnostics: [] });
      if (url.endsWith(`/workflow-packages/${key}`)) return response({ ...packageFixture, key });
      return response({ items: [] });
    }));
    renderPage(<PackageEditorPage />, `/workflow-packages/${key}`);
    const name = await screen.findByLabelText("工作流集名称");
    fireEvent.change(name, { target: { value: "未保存的原稿" } });
    fireEvent.change(screen.getByLabelText("选择导入文件"), {
      target: { files: [new File([JSON.stringify(source)], "incoming.yaml")] },
    });
    if (field === "business") {
      fireEvent.click(await screen.findByRole("button", { name: "替换当前草稿" }));
      expect(name).toHaveValue("导入的工作流");
      fireEvent.click(screen.getByRole("button", { name: "Main" }));
      expect(screen.getByDisplayValue("业务内容")).toBeVisible();
      expect(screen.getByRole("checkbox", { name: "缺少这部分时提醒我" })).toBeChecked();
    } else {
      await screen.findByText(/当前草稿已保留|用导入内容替换当前草稿/);
      expect(screen.queryByRole("button", { name: "替换当前草稿" })).not.toBeInTheDocument();
      expect(screen.getByText(/当前草稿已保留/)).toHaveAttribute("role", "alert");
      expect(name).toHaveValue("未保存的原稿");
    }
  });

  it("keeps the original if the editor cannot represent an otherwise accepted file", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("/validate-manifest"))
        return response({ definition: packageFixture.definition, plans: packageFixture.plans, diagnostics: [] });
      if (url.endsWith("/workflow-packages/existing")) return response(packageFixture);
      return response({ items: [] });
    }));
    renderPage(<PackageEditorPage />, "/workflow-packages/existing");
    const name = await screen.findByLabelText("工作流集名称");
    const incoming: Partial<typeof packageFixture.definition> = { ...packageFixture.definition };
    delete incoming.apiVersion;
    fireEvent.change(screen.getByLabelText("选择导入文件"), {
      target: { files: [new File([JSON.stringify(incoming)], "missing-version.yaml")] },
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("当前草稿已保留");
    expect(screen.queryByRole("button", { name: "替换当前草稿" })).not.toBeInTheDocument();
    expect(name).toHaveValue(packageFixture.definition.metadata.name);
  });

  it("asks before a new workflow file replaces the workflow it already belongs to", async () => {
    const saves: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string, options?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/validate-manifest"))
        return response({ definition: packageFixture.definition, plans: packageFixture.plans, contentHash: "hash", diagnostics: [] });
      if (url.endsWith("/workflow-packages") && options?.method === "POST") {
        saves.push(url);
        return response(packageFixture);
      }
      if (url.endsWith("/workflow-packages"))
        return response({ items: [{ ...packageFixture, key: packageFixture.definition.metadata.key }] });
      if (url.endsWith("/resources") || url.endsWith("/plugins")) return response({ items: [] });
      return response(packageFixture);
    }));
    renderPage(<PackageEditorPage />, "/");
    fireEvent.change(await screen.findByLabelText("选择导入文件"), {
      target: { files: [new File([packageFixture.source], "example.yaml", { type: "application/yaml" })] },
    });
    fireEvent.click(await screen.findByRole("button", { name: "替换当前草稿" }));
    fireEvent.click(screen.getByRole("button", { name: "保存工作流" }));
    expect(await screen.findByText(/对应已有的工作流「Example」/)).toBeVisible();
    expect(saves).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "更新已有工作流" }));
    await waitFor(() => expect(saves).toHaveLength(1));
  });
  function stubNewWorkflowSave(list: () => Response | Promise<Response>) {
    const saves: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string, options?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/validate-manifest"))
        return response({ definition: packageFixture.definition, plans: packageFixture.plans, contentHash: "hash", diagnostics: [] });
      if (url.endsWith("/workflow-packages") && options?.method === "POST") {
        saves.push(url);
        return response(packageFixture);
      }
      if (url.endsWith("/workflow-packages")) return list();
      if (url.endsWith("/resources") || url.endsWith("/plugins")) return response({ items: [] });
      return response(packageFixture);
    }));
    return saves;
  }
  async function importAndSave() {
    renderPage(<PackageEditorPage />, "/");
    fireEvent.change(await screen.findByLabelText("选择导入文件"), {
      target: { files: [new File([packageFixture.source], "example.yaml", { type: "application/yaml" })] },
    });
    fireEvent.click(await screen.findByRole("button", { name: "替换当前草稿" }));
    fireEvent.click(screen.getByRole("button", { name: "保存工作流" }));
  }
  it("saves a new workflow only after the existing workflows have been read", async () => {
    let listed = false;
    const saves = stubNewWorkflowSave(() => listed
      ? response({ items: [{ ...packageFixture, key: packageFixture.definition.metadata.key }] })
      : new Response(JSON.stringify({ code: "unavailable", message: "List unavailable", details: [] }), { status: 503, headers: { "content-type": "application/json" } }));
    await importAndSave();
    const retry = await screen.findByRole("button", { name: "重试" });
    expect(saves).toEqual([]);
    expect(screen.queryByText(/对应已有的工作流/)).not.toBeInTheDocument();
    listed = true;
    fireEvent.click(retry);
    expect(await screen.findByText(/对应已有的工作流「Example」/)).toBeVisible();
    expect(saves).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "更新已有工作流" }));
    await waitFor(() => expect(saves).toHaveLength(1));
  });
  it("keeps a new workflow locked and shows the save running while the existing workflows are read", async () => {
    let reads = 0;
    let open = () => {};
    const gate = new Promise<void>((resolve) => { open = resolve; });
    const saves = stubNewWorkflowSave(async () => {
      if (reads++) await gate;
      return response({ items: [] });
    });
    await importAndSave();
    expect(await screen.findByRole("button", { name: "正在保存…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "导入工作流" })).toBeDisabled();
    expect(screen.getByLabelText("工作流集名称")).toBeDisabled();
    expect(saves).toEqual([]);
    open();
    await waitFor(() => expect(saves).toHaveLength(1));
  });
});
describe("workflow discovery", () => {
  it("offers a retry instead of an empty workflow list when the list cannot be read", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ code: "unavailable", message: "List unavailable", details: [] }), { status: 503, headers: { "content-type": "application/json" } })));
    renderPage(<PackagesPage />);
    expect(await screen.findByRole("button", { name: "重试" })).toBeVisible();
    expect(screen.queryByText("还没有工作流")).not.toBeInTheDocument();
  });
  it("names unnamed workflows by their keys when choosing a task to start", async () => {
    const [workflow] = Object.values(packageFixture.definition.workflows);
    const definition = { ...packageFixture.definition, workflows: { daily: { ...workflow, name: "" }, weekly: { ...workflow, name: "" } } };
    vi.stubGlobal("fetch", vi.fn(async () => response({ ...packageFixture, definition })));
    renderPage(<LaunchPage />, "/workflow-packages/example");
    expect(await screen.findByRole("heading", { name: "daily" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "weekly" })).toBeVisible();
    expect(screen.getByRole("link", { name: "填写daily" })).toHaveAttribute("href", "/tasks/new?packageKey=example&workflowKey=daily");
    expect(screen.queryByText(/未命名/)).not.toBeInTheDocument();
  });
});
describe("execution inspection", () => {
  it("shows all merged dependency sources and real terminal reasons", () => {
    render(
      <DependencyGraph
        plan={{
          workflowKey: "main",
          nodeOrder: ["first", "last"],
          dependencies: { first: [], last: ["first"] },
          edges: [
            {
              source: "first",
              target: "last",
              sources: ["control", "input", "condition"],
              paths: ["nodes.last.dependsOn", "nodes.last.condition"],
            },
          ],
        }}
        evidence={[
          {
            ...runFixture.evidence[0],
            nodeId: "last",
            status: "blocked",
            errorCode: "upstream_failed",
          },
        ]}
      />,
    );
    expect(screen.getByText("步骤 1 → 步骤 2")).toBeVisible();
    for (const source of ["等待完成", "使用结果", "根据结果判断"])
      expect(screen.getByText(source)).toBeVisible();
    expect(screen.getByText("前置步骤未完成")).toBeVisible();
    expect(screen.queryByText("upstream_failed")).not.toBeInTheDocument();
  });
  it("renders invocation ownership separately from the dependency graph", () => {
    renderPage(<EvidenceTree evidence={runFixture.evidence} />);
    const tree = screen.getByLabelText("步骤与服务操作");
    const node = within(tree)
      .getByRole("link", { name: "任务步骤 · 已尝试 1 次" })
      .closest("li")!;
    expect(
      within(node).getByRole("link", { name: "服务操作 1 · 第 1 次" }),
    ).toHaveAttribute("href", "/?tab=evidence&target=tool-1");
    expect(within(node).getByText("结果未确认")).toBeVisible();
    expect(within(node).queryByText("operation-stable")).not.toBeInTheDocument();
  });
  it("validates evidence deep links against the loaded run", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(runFixture)));
    renderPage(<RunPage />, "/runs/run-1?tab=evidence&target=missing");
    expect(
      await screen.findByText("本次任务中找不到所选操作"),
    ).toBeVisible();
  });
  it("inspects a planned node without inventing missing input or reporting an invalid evidence link", async () => {
    const run = {
      ...runFixture,
      spec: {
        ...runFixture.spec,
        plan: {
          workflowKey: "main",
          nodeOrder: ["answer", "future"],
          dependencies: { answer: [], future: ["answer"] },
          edges: [
            {
              source: "answer",
              target: "future",
              sources: ["control"],
              paths: ["$.workflows.main.nodes.future.dependsOn.0"],
            },
          ],
        },
      },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => response(run)),
    );
    renderPage(<RunPage />, "/runs/run-1?tab=graph");
    fireEvent.click(await screen.findByRole("button", { name: "步骤 2" }));
    expect(
      await screen.findByText("步骤 2：尚未开始处理"),
    ).toBeVisible();
    expect(
      screen.queryByText("本次任务中找不到所选操作"),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Input JSON")).not.toBeInTheDocument();
  });
  it("loads CAS text only on demand and clears an unrelated artifact selection", async () => {
    const ref = {
      digest: `sha256:${"a".repeat(64)}`,
      sizeBytes: 42,
      mediaType: "application/json",
    };
    const fetcher = vi
      .fn()
      .mockResolvedValue(new Response('{"amount":"99999999999999999.01"}'));
    vi.stubGlobal("fetch", fetcher);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <ArtifactValue label="Output" value={ref} />
      </QueryClientProvider>,
    );
    expect(fetcher).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "阅读附件正文" }));
    expect(await screen.findByText("99999999999999999.01")).toBeVisible();
    expect(screen.queryByText(ref.digest)).not.toBeInTheDocument();
    rerender(
      <QueryClientProvider client={client}>
        <ArtifactValue label="Output" value={{ other: "value" }} />
      </QueryClientProvider>,
    );
    expect(
      screen.queryByText("99999999999999999.01"),
    ).not.toBeInTheDocument();
  });
  it("discovers nested CAS references without converting ordinary money strings", () => {
    const ref = {
      digest: `sha256:${"a".repeat(64)}`,
      sizeBytes: 100,
      mediaType: "application/json",
    };
    expect(
      findArtifacts({ amount: "999999999999999999.01", rows: [ref] }),
    ).toEqual([{ path: "$.rows.0", ref }]);
    expect(
      findArtifacts({
        digest: "some-key",
        sizeBytes: 0,
        mediaType: "text/plain",
      }),
    ).toEqual([]);
  });
});
describe("resources and independent plugins", () => {
  it("does not refill saved credential values and clears newly submitted credentials", async () => {
    const resource = {
      resourceId: "model",
      kind: "model",
      config: { name: "我的模型", baseUrl: "http://localhost:18081/v1", modelId: "local", apiStyle: "chat_completions" },
      hasCredentials: true,
      credentialRevision: "revision-1",
    };
    const fetcher = vi.fn(async (input: unknown, init?: RequestInit) =>
      response(init?.method === "POST" ? resource : { items: String(input).includes("plugins") ? [] : [resource] }),
    );
    vi.stubGlobal("fetch", fetcher);
    renderPage(<ResourcesPage />);
    fireEvent.click(await screen.findByRole("button", { name: "编辑 我的模型" }));
    expect(screen.getByLabelText("服务密钥")).toHaveValue("");
    fireEvent.change(screen.getByLabelText("服务密钥"), {
      target: { value: "new-private-value" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存连接" }));
    await waitFor(() =>
      expect(screen.getByLabelText("服务密钥")).toHaveValue(""),
    );
    const write = fetcher.mock.calls.find(
      ([, init]) => init?.method === "POST",
    )!;
    expect(JSON.parse(write[1]!.body as string).credentials).toEqual({
      apiKey: "new-private-value",
    });
    expect(document.body.textContent).not.toContain("new-private-value");
  });
  it("does not echo credential values from rejected saves into diagnostics", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_input: unknown, init?: RequestInit) => init?.method === "POST"
      ? new Response(JSON.stringify({ code: "resource_invalid", message: "rejected private-secret", details: [] }), { status: 422, headers: { "content-type": "application/json" } })
      : response({ items: [] })));
    renderPage(<ResourcesPage />);
    fireEvent.click(screen.getByRole("button", { name: "添加连接" }));
    fireEvent.change(screen.getByLabelText("连接名称"), { target: { value: "另一模型" } });
    fireEvent.change(screen.getByLabelText("服务地址"), { target: { value: "http://localhost:18081/v1" } });
    fireEvent.change(screen.getByLabelText("模型名称"), { target: { value: "local" } });
    fireEvent.change(screen.getByLabelText("服务密钥"), { target: { value: "private-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "保存连接" }));
    expect(await screen.findByText("有些内容需要调整")).toBeVisible();
    expect(screen.getByLabelText("服务密钥")).toHaveValue("private-secret");
    for (const alert of screen.getAllByRole("alert"))
      expect(alert).not.toHaveTextContent("private-secret");
  });
  it("takes business page links from enabled plugin releases and rejects executable URLs", async () => {
    const release = {
      pluginId: "external/weather",
      releaseId: "2",
      protocolVersion: "v1",
      artifactDigest: "sha256:a",
      pageUrl: "https://weather.example/workspace",
      configSchema: { type: "object", title: "天气服务" },
      tools: [],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        response({
          items: [
            {
              pluginId: release.pluginId,
              enabled: true,
              health: {
                status: "not_observed",
                observedAt: null,
                errorCode: null,
                runId: null,
                operationId: null,
                evidenceId: null,
              },
              release,
            },
          ],
        }),
      ),
    );
    renderPage(<PluginsPage />);
    expect(
      await screen.findByRole("link", { name: "打开服务" }),
    ).toHaveAttribute("href", expect.stringContaining("https://weather.example/workspace?sdTheme="));
    expect(screen.getByRole("link", { name: "打开服务" })).not.toHaveAttribute("target");
    expect(screen.getByText("天气服务")).toBeVisible();
    expect(document.body.textContent).not.toContain("external/weather");
    expect(safePluginPageUrl("javascript:alert(1)")).toBeNull();
    expect(safePluginPageUrl("data:text/html,x")).toBeNull();
  });
  it("edits exact string inputs without adding omitted optional values", () => {
    const change = vi.fn(), dirty = vi.fn();
    render(<LaunchInputs schema={{ type: "object", properties: { amount: { type: "string" }, optional: { type: "string" } }, required: ["amount"] }} value={{ amount: "1.00" }} onChange={change} onDirtyChange={dirty} />);
    fireEvent.change(screen.getByLabelText("amount"), { target: { value: "99999999999999999.01" } });
    expect(change).toHaveBeenCalledWith({ amount: "99999999999999999.01" });
    expect(dirty).toHaveBeenLastCalledWith(false);
  });
  it("refuses ambiguous duplicate keys instead of replacing a definition", () => {
    expect(() =>
      updateSource(
        initialPackageSource +
          "\nmetadata: {key: duplicate, name: Duplicate}\n",
        ["metadata", "name"],
        "Changed",
      ),
    ).toThrow();
  });
});
