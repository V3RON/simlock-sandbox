import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { NodeDaemonLauncher } from "./index.js";

// why: #140. On Windows a `mkdir` of a drive root (`D:\`) rejects with EPERM even though it exists,
// recursive or not (Node's `fs.mkdir` docs say so); on POSIX `/` does not, so no host the unit lane
// runs on can make a real one. This mock stands one temporary directory in for that root: every
// `mkdir` of exactly that path fails as Windows fails, and every other call goes to the real `mkdir`.
const refused = vi.hoisted(() => ({ path: "" }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const mkdirLikeADriveRoot = (async (path: string, ...rest: never[]) => {
    if (path === refused.path) {
      throw Object.assign(new Error(`EPERM: operation not permitted, mkdir '${path}'`), {
        code: "EPERM",
        errno: -4048,
        path,
        syscall: "mkdir",
      });
    }
    return await actual.mkdir(path, ...rest);
  }) as typeof actual.mkdir;
  return { ...actual, mkdir: vi.fn(mkdirLikeADriveRoot) };
});

describe("NodeDaemonLauncher with SIMLOCK_HOME directly under a parent that refuses mkdir", () => {
  let root = "";

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "simlock-drive-root-"));
    refused.path = root;
  });

  afterEach(async () => {
    refused.path = "";
    await rm(root, { force: true, recursive: true });
  });

  it("launches the daemon whether the home is new or already exists, never creating the existing parent", async () => {
    const fresh = join(root, "simlock");
    const existing = join(root, "simlock-existing");
    await mkdir(existing);

    for (const [home, logPath] of [
      [fresh, join(fresh, "daemon.log")],
      [existing, join(existing, "gateway", "daemon.log")],
    ] as const) {
      const launched = await new NodeDaemonLauncher({
        args: ["-e", "console.log('started')"],
        command: process.execPath,
        logPath,
        simlockHome: home,
      })
        .launch()
        .then(
          () => "launched",
          (error: unknown) => (error as { code?: string }).code ?? String(error),
        );
      expect({ home, launched }).toEqual({ home, launched: "launched" });
      await expect.poll(async () => (await readFile(logPath, "utf8")).trim()).toBe("started");
    }

    expect((await stat(fresh)).isDirectory()).toBe(true);
    expect(vi.mocked(mkdir).mock.calls.filter(([path]) => path === root)).toEqual([]);
  });
});
