import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ThemeProvider } from "./components/theme-provider";
import { router } from "./routes";
import { stubInsecureContext } from "./test/insecure-context";
import { packageFixture } from "./pages/platform/fixtures";

Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: () => null,
    removeItem: () => undefined,
    setItem: () => undefined,
  },
});

type RouteWithHandle = {
  handle?: unknown;
  index?: boolean;
  path?: string;
  lazy?: () => Promise<unknown>;
};

type RouteHandle = {
  pattern: string;
  testId: string;
};

function childRoutes(): readonly RouteWithHandle[] {
  const root = router.routes.find((route) => route.path === "/");
  return (root?.children ?? []) as readonly RouteWithHandle[];
}

function routeEntry(pattern: string): string {
  if (pattern === "*") {
    return "/does-not-exist";
  }

  return pattern.replace(/:([A-Za-z0-9_]+)/g, (_match, param: string) => {
    return (
      {
        packageId: "example",
        runId: "run-example",
        scheduleId: "schedule-example",
      }[param] ?? "1"
    );
  });
}

function renderRoute(entry: string) {
  const testRouter = createMemoryRouter(router.routes, {
    initialEntries: [entry],
  });

  return render(
    <ThemeProvider>
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false } },
          })
        }
      >
        <RouterProvider router={testRouter} />
      </QueryClientProvider>
    </ThemeProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockImplementation(
        async () =>
          new Response(
            JSON.stringify({
              code: "test_unavailable",
              message: "Fixture API unavailable",
              details: [],
            }),
            { status: 503, headers: { "content-type": "application/json" } },
          ),
      ),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("router", () => {
  it("opens a saved package named new without reusing the new-workflow draft", async () => {
    const definition = structuredClone(packageFixture.definition);
    definition.metadata = { key: "new", name: "Saved document", description: "" };
    const saved = { ...packageFixture, definition, key: "new", source: JSON.stringify(definition) };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(
      url.endsWith("/workflow-packages/new") ? saved :
        { items: url.endsWith("/workflow-packages") ? [saved] : [] },
    )));
    const draft = renderRoute("/workflow-packages/new");
    fireEvent.change(await screen.findByLabelText("工作流集名称"), { target: { value: "Separate draft" } });
    draft.unmount();
    const catalog = renderRoute("/workflow-packages");
    fireEvent.click(await screen.findByRole("link", { name: "编辑" }));
    expect(await screen.findByLabelText("工作流集名称")).toHaveValue("Saved document");
    catalog.unmount();
    renderRoute("/workflow-packages/new");
    expect(await screen.findByLabelText("工作流集名称")).toHaveValue("Separate draft");
  });

  it("opens a schedule whose creation identity matches the new-schedule path", async () => {
    const saved = {
      id: "new", name: "Saved timing", packageKey: "example", workflowKey: "main",
      parameters: {}, cron: "0 9 * * *", timeZone: "UTC", overlapPolicy: "skip",
      catchupWindowSeconds: 60, paused: true, revision: 1, syncedRevision: 1, syncStatus: "synced",
    };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(
      url.endsWith("/schedules/new") ? saved : url.endsWith("/preview")
        ? { times: [], scope: "applied", paused: true, observedAt: "2026-09-10T00:00:00Z" }
        : { items: url.endsWith("/schedules") ? [saved] : [] },
    )));
    renderRoute("/scheduled-tasks");
    fireEvent.click(await screen.findByRole("link", { name: "查看 Saved timing" }));
    expect(await screen.findByLabelText("安排名称")).toHaveValue("Saved timing");
    expect(screen.getByRole("button", { name: "保存安排" })).toBeVisible();
  });

  it.each([
    ["in a secure context", () => undefined],
    ["over plain HTTP without secure-context APIs", stubInsecureContext],
  ])("renders every registered route without crashing %s", async (_context, setup) => {
    setup();
    for (const route of childRoutes()) {
      const handle = route.handle as RouteHandle | undefined;

      expect(
        handle,
        `Missing handle for ${route.path ?? "index"}`,
      ).toBeDefined();
      await route.lazy?.();
      const view = renderRoute(routeEntry(handle?.pattern ?? "*"));

      expect(await screen.findByTestId(handle?.testId ?? "")).toBeVisible();
      view.unmount();
    }
  });
});
