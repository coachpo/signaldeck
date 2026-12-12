import { RouterProvider } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "sonner";
import { ErrorBoundary } from "./components/shared/error-boundary";
import { ThemeProvider } from "./components/theme-provider";
import { queryKeys } from "./lib/query-keys";
import { router } from "./routes";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

// Platform responses can contain arbitrary JSON fields. The default deep merge
// interprets "constructor" and "__proto__" as object internals instead of data.
queryClient.setQueryDefaults(queryKeys.platform.all, { structuralSharing: false });

export default function App() {
  return (
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <ErrorBoundary>
          <RouterProvider router={router} />
        </ErrorBoundary>
        <Toaster position="top-right" richColors />
      </QueryClientProvider>
    </ThemeProvider>
  );
}
