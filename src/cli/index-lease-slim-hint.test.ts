import { describe, expect, it } from "vitest";
import type { LeaseGrant } from "../admin/index.js";
import { runCli } from "./index.js";
import { detachedGrant, fakeClient, outputCapture } from "./test-index.js";

const ALL_CATEGORIES = [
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

const slimGrant = (except?: string[]): LeaseGrant => ({
  ...detachedGrant,
  device: { ...detachedGrant.device, mode: "slim", ...(except === undefined ? {} : { except }) },
});

const hintLine = (names: readonly string[]): string =>
  `slim: ${names.join(", ")} off; use --except <name> or --mode full`;

describe("simlock lease: a slim iOS lease says which categories are off", () => {
  it("prints one stderr notice naming the slim categories the lease did not keep", async () => {
    const cases = [
      { args: [], except: undefined, named: ALL_CATEGORIES },
      {
        args: ["--except", "siri"],
        except: ["siri"],
        named: ALL_CATEGORIES.filter((name) => name !== "siri"),
      },
    ];
    for (const { args, except, named } of cases) {
      const output = outputCapture();
      const exitCode = await runCli(
        ["lease", "--platform", "ios", "--mode", "slim", "--detach", ...args],
        output.environmentWith({
          connectAdmin: async () =>
            fakeClient({
              requestLease: () => Promise.resolve(slimGrant(except)),
              getCatalog: () =>
                Promise.resolve({
                  platforms: [
                    {
                      platform: "ios",
                      models: [],
                      runtimes: [],
                      modelAliases: {},
                      classDefaults: {},
                      modelClasses: {},
                      modelRuntimes: {},
                      slimCategories: ALL_CATEGORIES,
                    },
                  ],
                }),
            }),
        }),
      );
      expect(exitCode, args.join(" ")).toBe(0);
      expect(JSON.parse(output.stdout.trim()).device.mode, args.join(" ")).toBe("slim");
      const notices = output.stderr
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { notice?: string })
        .map((line) => line.notice)
        .filter((notice) => notice?.startsWith("slim:"));
      expect(notices, args.join(" ")).toEqual([hintLine(named)]);
    }
  });
});
