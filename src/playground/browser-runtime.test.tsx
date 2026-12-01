import { describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";

const roots = vi.hoisted(() => [] as { unmount: ReturnType<typeof vi.fn> }[]);
const sent = vi.hoisted(() => [] as { type: string; page?: string; lock?: unknown }[]);
vi.mock("react-dom", () => ({
  flushSync: (callback: () => void) => callback(),
}));
vi.mock("@flanksource/page-runtime/host", () => ({ PageFrame: () => null }));
vi.mock("react-dom/client", () => ({
  createRoot: () => {
    const root = {
      unmount: vi.fn(),
      render: (
        element: ReactElement<{
          onBridge: (value: unknown) => void;
          onMessage: (value: { type: "status"; state: "ready" }) => void;
        }>,
      ) => {
        const ready = () =>
          element.props.onMessage({ type: "status", state: "ready" });
        element.props.onBridge({
          send: (message: { type: string; page?: string; lock?: unknown }) => {
            sent.push(message);
            ready();
          },
          request: async () => ({
            message: { type: "snapshot", html: "<html>Preview</html>" },
          }),
        });
        queueMicrotask(ready);
      },
    };
    roots.push(root);
    return root;
  },
}));

import { createBrowserPreview, pageRuntimeError } from "./browser-runtime";

describe("pageRuntimeError", () => {
  const directory = "playground-0b8c2f4e-1d2a-4c3b-9e8f-7a6b5c4d3e2f";
  const pageUrl = `/src/${directory}/reports/Report.tsx?page=${encodeURIComponent(`${directory}/reports/Report.tsx`)}`;

  it("locates a link failure in the page's file and drops the page directory from its message", () => {
    const error = pageRuntimeError({ phase: "link", file: pageUrl, line: 10, message: `${pageUrl}:10: import @acme is outside the library set` }, directory);
    expect({ message: error.message, phase: error.phase, location: error.location }).toEqual({
      message: "link: reports/Report.tsx:10: import @acme is outside the library set",
      phase: "link",
      location: { file: "reports/Report.tsx", line: 10 },
    });
  });

  it("locates a stack-derived render failure whose file has no /src/ prefix", () => {
    const error = pageRuntimeError({ phase: "render", file: `${directory}/Chart.tsx`, line: 4, column: 17, message: "x is not defined" }, directory);
    expect({ message: error.message, location: error.location }).toEqual({
      message: "Chart.tsx:4:17: render: x is not defined",
      location: { file: "Chart.tsx", line: 4, column: 17 },
    });
  });

  it("leaves a library failure unlocated", () => {
    const error = pageRuntimeError({ phase: "compile", file: "/npm/@acme/ui@1.0.0/index.js", line: 2, message: "Unexpected token" }, directory);
    expect({ message: error.message, location: error.location }).toEqual({
      message: "/npm/@acme/ui@1.0.0/index.js:2: compile: Unexpected token",
      location: undefined,
    });
  });
});

describe("browser preview instances", () => {
  it("updates and disposes one editor without unmounting another editor", async () => {
    vi.stubGlobal(
      "URL",
      Object.assign(URL, {
        createObjectURL: vi.fn(() => "blob:preview"),
        revokeObjectURL: vi.fn(),
      }),
    );
    const first = createBrowserPreview(),
      second = createBrowserPreview();
    const a = document.createElement("div"),
      b = document.createElement("div");
    document.body.append(a, b);
    const options = {
      runtimeOrigin: "http://127.0.0.1:9999",
      code: "export default () => null",
      ext: "jsx",
      header: "",
      footer: "",
      css: "",
      data: null,
      dependencies: {},
      format: "html" as const,
      onStatus: vi.fn(),
      onError: vi.fn(),
    };
    await first.render({ ...options, container: a });
    await second.render({ ...options, container: b });
    await first.render({
      ...options,
      code: "export default () => <h1>Draft</h1>",
      container: a,
    });
    expect(roots).toHaveLength(2);
    first.dispose();
    await Promise.resolve();
    expect(roots[0]!.unmount).toHaveBeenCalledOnce();
    expect(roots[1]!.unmount).not.toHaveBeenCalled();
    expect(b.querySelector("a")?.download).toBe("report.html");
    second.dispose();
    a.remove();
    b.remove();
    vi.unstubAllGlobals();
  });

  it("hands exports to onExports instead of rendering its own actions, and clears them on invalidate", async () => {
    vi.stubGlobal(
      "URL",
      Object.assign(URL, {
        createObjectURL: vi.fn(() => "blob:exports"),
        revokeObjectURL: vi.fn(),
      }),
    );
    const preview = createBrowserPreview();
    const container = document.createElement("div");
    document.body.append(container);
    const onExports = vi.fn();
    await preview.render({
      container,
      runtimeOrigin: "http://127.0.0.1:9999",
      code: "export default () => null",
      ext: "jsx",
      header: "",
      footer: "",
      css: "",
      data: null,
      dependencies: {},
      format: "pdf",
      onStatus: vi.fn(),
      onError: vi.fn(),
      onExports,
    });
    expect(onExports).toHaveBeenLastCalledWith({
      htmlUrl: "blob:exports",
      print: expect.any(Function),
    });
    expect(container.querySelector(".browser-actions")?.childElementCount).toBe(0);
    preview.invalidate();
    expect(onExports).toHaveBeenLastCalledWith(null);
    preview.dispose();
    container.remove();
    vi.unstubAllGlobals();
  });

  it("re-opens the page with a host-composed lock only when the lock changes", async () => {
    vi.stubGlobal(
      "URL",
      Object.assign(URL, {
        createObjectURL: vi.fn(() => "blob:lock"),
        revokeObjectURL: vi.fn(),
      }),
    );
    const preview = createBrowserPreview();
    const container = document.createElement("div");
    document.body.append(container);
    const options = {
      container,
      runtimeOrigin: "http://127.0.0.1:9999",
      code: "export default () => null",
      ext: "jsx",
      header: "",
      footer: "",
      css: "",
      data: null,
      dependencies: {},
      format: "html" as const,
      onStatus: vi.fn(),
      onError: vi.fn(),
    };
    const linked = { lock: 2, page: "report.jsx", versions: { react: "19.0.0" } } as unknown as NonNullable<Parameters<typeof preview.render>[0]["lock"]>;
    await preview.render(options);
    sent.length = 0;
    await preview.render({ ...options, lock: linked });
    await preview.render({ ...options, lock: linked });
    expect(sent.map(({ type, page, lock }) => ({ type, lockMatchesPage: (lock as { page: string }).page === page, lock }))).toEqual([
      { type: "open", lockMatchesPage: true, lock: { ...linked, page: expect.stringMatching(/^playground-[\w-]+\/report\.jsx$/) } },
    ]);
    await expect(preview.render({ ...options, lock: { ...linked, page: "other.jsx" } })).rejects.toThrow(
      "The lock was resolved for page other.jsx, but the preview opens report.jsx",
    );
    preview.dispose();
    container.remove();
    vi.unstubAllGlobals();
  });
});
