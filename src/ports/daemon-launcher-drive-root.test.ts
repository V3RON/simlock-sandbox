import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { NodeDaemonLauncher } from "./index.js";

// why: a home directly under the filesystem root, which this test never creates for real: the
// mock below records what the launcher does to it and lets every other path through.
const { HOME, calls } = vi.hoisted(() => ({
  HOME: "/simlock-drive-root-test-home",
  calls: [] as Array<{
    readonly call: string;
    readonly path: string;
    readonly mode: number | undefined;
  }>,
}));

// why: #122. Node on Windows rejects a recursive `mkdir` of a drive root (`D:\`) with `EPERM`
// although the root exists (the Node `fs.mkdir` docs say so); on POSIX the same call for `/`
// succeeds. This mock gives a recursive `mkdir` of any root (`dirname(p) === p`) the Windows
// answer, so the launch path that runs on Windows runs here.
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const { dirname: parentOf } = await import("node:path");
  return {
    ...actual,
    mkdir: vi.fn(async (path: string, options?: { recursive?: boolean; mode?: number }) => {
      if (options?.recursive === true && parentOf(path) === path) {
        throw Object.assign(new Error(`EPERM: operation not permitted, mkdir '${path}'`), {
          code: "EPERM",
          errno: -4048,
          syscall: "mkdir",
          path,
        });
      }
      if (path === HOME) {
        calls.push({ call: "mkdir", path, mode: options?.mode });
        return undefined;
      }
      return actual.mkdir(path, options);
    }),
    chmod: vi.fn(async (path: string, mode: number) => {
      if (path === HOME) {
        calls.push({ call: "chmod", path, mode });
        return;
      }
      return actual.chmod(path, mode);
    }),
  };
});

describe("NodeDaemonLauncher with SIMLOCK_HOME directly under a drive root (#122)", () => {
  it("launches the daemon and creates the home owner-only when a recursive mkdir of the root fails EPERM, as on Windows", async () => {
    expect(dirname(HOME)).toBe("/");
    const directory = await mkdtemp(join(tmpdir(), "simlock-launcher-root-"));
    const logPath = join(directory, "gateway", "daemon.log");
    try {
      const launched = new NodeDaemonLauncher({
        args: ["-e", "console.log(process.env.SIMLOCK_HOME)"],
        command: process.execPath,
        logPath,
        simlockHome: HOME,
      }).launch();

      await expect(launched).resolves.toEqual({
        exited: expect.any(Promise),
        readOutput: expect.any(Function),
      });
      await expect.poll(async () => (await readFile(logPath, "utf8")).trim()).toBe(HOME);
      expect(calls).toEqual([
        { call: "mkdir", path: HOME, mode: 0o700 },
        { call: "chmod", path: HOME, mode: 0o700 },
      ]);
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });
});
