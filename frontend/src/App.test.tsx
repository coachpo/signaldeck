import type { ReactNode } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useTaskDraft, useTaskDraftMutations } from "./hooks/use-task-drafts";

let page: ReactNode = null;
afterEach(() => {
  page = null;
  vi.unstubAllGlobals();
});

vi.mock("react-router", () => ({
  RouterProvider: () => <div data-testid="router-provider">{page}</div>,
}));

vi.mock("sonner", () => ({
  Toaster: ({
    position,
    richColors,
  }: {
    position?: string;
    richColors?: boolean;
  }) => (
    <div
      data-testid="sonner-toaster"
      data-position={position}
      data-rich-colors={String(richColors)}
    />
  ),
}));

vi.mock("./components/theme-provider", () => ({
  ThemeProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("./routes", () => ({
  router: {},
}));

import App from "./App";

function fields(key: string, count: number) {
  return [{ [key]: key === "constructor" ? null : count, count }];
}

function DraftProbe({ id }: { id: string }) {
  const { data } = useTaskDraft(id);
  const { save } = useTaskDraftMutations();
  if (!data) return null;
  return <>
    <button onClick={() => save.mutate({ ...data, parameters: fields(id, 2) })}>Save</button>
    <output>{JSON.stringify(data.parameters)}</output>
    {save.isError && <p>Save failed</p>}
  </>;
}

describe("App", () => {
  it.each(["constructor", "__proto__"])("retains a draft's own %s field through save and reload", async (key) => {
    let saved = { id: key, name: "Draft", parameters: fields(key, 1), revision: 1 };
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      if (init.method === "PUT")
        saved = { ...saved, parameters: JSON.parse(String(init.body)).parameters, revision: 2 };
      return Response.json(saved);
    }));
    page = <DraftProbe id={key} />;
    render(<App />);
    expect(await screen.findByText(JSON.stringify(fields(key, 1)))).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(JSON.stringify(fields(key, 2)))).toBeVisible();
    expect(screen.queryByText("Save failed")).not.toBeInTheDocument();
  });
  it("mounts the sonner toaster in the top-right with rich colors", () => {
    render(<App />);
    expect(screen.getByTestId("router-provider")).toBeVisible();
    expect(screen.getByTestId("sonner-toaster")).toHaveAttribute("data-position", "top-right");
    expect(screen.getByTestId("sonner-toaster")).toHaveAttribute("data-rich-colors", "true");
  });
});
