import { describe, expect, it } from "vitest";
import type { CatalogGetOutput } from "../simlock-client/client.js";
import { runCli } from "./index.js";
import { detachedGrant, fakeClient, outputCapture } from "./test-index.js";

const ALL_SIXTEEN = [
  "widgets",
  "siri",
  "search",
  "icloud",
  "store",
  "pim",
  "web",
  "family",
  "health",
  "photos",
  "apps",
  "messaging",
  "connectivity",
  "telemetry",
  "mdm",
  "other",
];

function iosCatalog(slimCategories: readonly string[]): CatalogGetOutput {
  return {
    platforms: [
      {
        platform: "ios",
        defaultRuntime: "26.5",
        modelAliases: {},
        classDefaults: {},
        modelClasses: {},
        modelRuntimes: {},
        models: [],
        runtimes: ["26.5"],
        slimCategories: [...slimCategories],
      },
    ],
  };
}

function slimGrant(except?: readonly string[]) {
  return {
    ...detachedGrant,
    device: {
      ...detachedGrant.device,
      mode: "slim" as const,
      ...(except === undefined ? {} : { except: [...except] }),
    },
  };
}

function slimNotices(stderr: string): string[] {
  return stderr
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as { notice?: string })
    .flatMap((line) => (line.notice?.startsWith("slim:") === true ? [line.notice] : []));
}

describe("simlock lease: the slim hint line", () => {
  it("prints one stderr notice naming the categories a slim iOS lease has off, after the grant", async () => {
    const cases = [
      { args: [], except: undefined, named: ALL_SIXTEEN },
      {
        args: ["--except", "siri"],
        except: ["siri"],
        named: ALL_SIXTEEN.filter((name) => name !== "siri"),
      },
    ];
    for (const { args, except, named } of cases) {
      const output = outputCapture();
      const exitCode = await runCli(
        ["lease", "--platform", "ios", "--mode", "slim", ...args, "--detach"],
        output.environmentWith({
          connectAdmin: async () =>
            fakeClient({
              getCatalog: () => Promise.resolve(iosCatalog(ALL_SIXTEEN)),
              requestLease: () => Promise.resolve(slimGrant(except)),
            }),
        }),
      );
      expect(exitCode).toBe(0);
      expect(JSON.parse(output.stdout)).toMatchObject({ device: { mode: "slim" } });
      expect(slimNotices(output.stderr)).toEqual([
        `slim: ${named.join(", ")} off; use --except <name> or --mode full`,
      ]);
    }
  });
});
