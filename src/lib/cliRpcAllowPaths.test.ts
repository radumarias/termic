// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(null) }));

import { sandboxLists } from "./cliRpc";

describe("the sandbox lists of `termic new --allow-path`", () => {
  const settings = { sandbox_default_rw_paths: ["/g", "/both"], sandbox_default_allowed_hosts: ["g.acme.com"] };
  const project = { sandbox_rw_paths: ["/p", "/both"], sandbox_allowed_hosts: ["p.acme.com"] };

  it("adds the asked paths to the global and project ones, and no hosts", () => {
    expect(sandboxLists(settings, project, ["/asked", "/p"])).toEqual({
      rwPaths: ["/g", "/both", "/p", "/asked"],
      allowedHosts: ["g.acme.com", "p.acme.com"],
    });
  });

  it("is the global and project lists when nothing was asked", () => {
    expect(sandboxLists(settings, project, undefined).rwPaths).toEqual(["/g", "/both", "/p"]);
    expect(sandboxLists(null, undefined, undefined)).toEqual({ rwPaths: [], allowedHosts: [] });
  });
});
