import { act, render, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useConnectionDraft } from "@/pages/platform/use-connection-draft";
import { useUnsavedWork } from "./use-unsaved-work";

function Editor({ changed }: { changed: boolean }) {
  useUnsavedWork(changed);
  return null;
}

it("protects unsaved edits from refresh and releases protection after saving", () => {
  const view = render(<Editor changed />);
  const unsafe = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(unsafe);
  expect(unsafe.defaultPrevented).toBe(true);
  view.rerender(<Editor changed={false} />);
  const saved = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(saved);
  expect(saved.defaultPrevented).toBe(false);
});

it("keeps an off-page connection draft protected until it has been saved", () => {
  const canLeave = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  const open = () => renderHook(() => useConnectionDraft("connection-session", { name: "Original" }));
  const first = open();
  act(() => first.result.current.update({ config: { name: "New name" }, credentials: {} }));
  first.unmount();
  expect(canLeave()).toBe(false);
  const reopened = open();
  expect(reopened.result.current.config.name).toBe("New name");
  act(() => reopened.result.current.saved(reopened.result.current.config));
  expect(canLeave()).toBe(true);
});
