import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { parseDefinition } from "@/lib/platform-authoring/package-source";
import { PackageEditorPage } from "./packages";
import { packageFixture } from "./fixtures";

afterEach(() => vi.unstubAllGlobals());

it.each(["accepted", "unavailable"])("keeps a later workflow edit when an earlier save settles off-page (%s)", async (outcome) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const writes: string[] = [];
  let stored: { key: string; name: string } | undefined;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const source = JSON.parse(String(init.body)).manifestSource;
      const definition = parseDefinition(source);
      if (url.endsWith("/validate-manifest"))
        return Response.json({ definition, plans: packageFixture.plans, diagnostics: [] });
      writes.push(definition.metadata.name);
      await gate;
      if (outcome === "unavailable" && writes.length === 1) return new Response(null, { status: 503 });
      stored = { key: definition.metadata.key, name: definition.metadata.name };
      return Response.json({ ...packageFixture, source, definition, ...stored });
    }
    return Response.json({ items: stored && url.endsWith("/workflow-packages") ? [stored] : [] });
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([
    { path: "/workflow-packages/new", element: <PackageEditorPage /> },
    { path: "/workflow-packages/:id", element: <p>保存的工作流</p> },
    { path: "/attention", element: <p>执行更新列表</p> },
  ], { initialEntries: ["/workflow-packages/new"] });
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  async function leave() {
    await act(() => router.navigate("/attention"));
    fireEvent.click(await screen.findByRole("button", { name: "保留草稿并离开" }));
    await screen.findByText("执行更新列表");
  }
  fireEvent.change(await screen.findByLabelText("工作流集名称"), { target: { value: "保存的版本" } });
  fireEvent.click(screen.getByRole("button", { name: "保存工作流" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  await leave();
  await act(() => router.navigate(-1));
  expect(await screen.findByLabelText("工作流集名称")).toHaveValue("保存的版本");
  fireEvent.change(screen.getByLabelText("工作流集名称"), { target: { value: "之后的编辑" } });
  await leave();
  release();
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(router.state.location.pathname).toBe("/attention");
  const closing = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(closing);
  await act(() => router.navigate(-1));
  expect(await screen.findByLabelText("工作流集名称")).toHaveValue("之后的编辑");
  expect(closing.defaultPrevented).toBe(true);
  expect(writes).toEqual(["保存的版本"]);
  fireEvent.click(screen.getByRole("button", { name: "保存工作流" }));
  if (outcome === "accepted") {
    fireEvent.click(await screen.findByRole("button", { name: "更新已有工作流" }));
  }
  await screen.findByText("保存的工作流");
  expect(writes).toEqual(["保存的版本", "之后的编辑"]);
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
});
