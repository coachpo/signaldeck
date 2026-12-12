import { useEffect } from "react";
import { registerRetainedWork } from "@/lib/retained-work";

/** Only for work whose lifetime matches the component, such as a hosted frame. */
export function useUnsavedWork(hasChanges: boolean) {
  useEffect(() => {
    if (!hasChanges) return;
    return registerRetainedWork(() => true, { warnOnUnload: true });
  }, [hasChanges]);
}
