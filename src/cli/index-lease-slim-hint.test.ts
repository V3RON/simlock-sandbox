import { describe, expect, it } from "vitest";
import type { LeaseGrant } from "../admin/index.js";
import { FakeClock } from "../ports/index.js";
import { runCli } from "./index.js";
import { detachedGrant, fakeClient, outputCapture, settle } from "./test-index.js";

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

const iosEntry = (slimCategories?: string[]) => ({
  platform: "ios" as const,
  models: [],
  runtimes: [],
  modelAliases: {},
  classDefaults: {},
  modelClasses: {},
  modelRuntimes: {},
  ...(slimCategories === undefined ? {} : { slimCategories }),
});

const androidEntry = { ...iosEntry(), platform: "android" as const };

const grantOf = (device: Partial<LeaseGrant["device"]>): LeaseGrant => ({
  ...detachedGrant,
  device: { ...detachedGrant.device, ...device },
});

const hintLine = (names: readonly string[]): string =>
  `slim: ${names.join(", ")} off; use --except <name> or --mode full`;

type Catalog = () => ReturnType<ReturnType<typeof fakeClient>["getCatalog"]>;
const answers =
  (...platforms: (ReturnType<typeof iosEntry> | typeof androidEntry)[]): Catalog =>
  () =>
    Promise.resolve({ platforms });

describe("simlock lease: a slim iOS lease says which categories are off", () => {
  it.each([
    {
      name: "slim, catalog names all 16: 16 in catalog order",
      grant: grantOf({ mode: "slim" }),
      catalog: answers(iosEntry(ALL_CATEGORIES)),
      named: ALL_CATEGORIES,
    },
    {
      name: "slim keeping siri: the other 15",
      grant: grantOf({ mode: "slim", except: ["siri"] }),
      catalog: answers(iosEntry(ALL_CATEGORIES)),
      named: ALL_CATEGORIES.filter((name) => name !== "siri"),
    },
    {
      name: "slim keeping 15 of 16: the 1 left",
      grant: grantOf({ mode: "slim", except: ALL_CATEGORIES.slice(1) }),
      catalog: answers(iosEntry(ALL_CATEGORIES)),
      named: ALL_CATEGORIES.slice(0, 1),
    },
    {
      name: "slim keeping 11 of 16: the 5 left",
      grant: grantOf({ mode: "slim", except: ALL_CATEGORIES.slice(5) }),
      catalog: answers(iosEntry(ALL_CATEGORIES)),
      named: ALL_CATEGORIES.slice(0, 5),
    },
    {
      name: "slim keeping every category the worker turns off: no line",
      grant: grantOf({ mode: "slim", except: ["store", "siri", "other"] }),
      catalog: answers(iosEntry(["store", "siri", "other"])),
    },
    {
      name: "catalog slimCategories empty: no line",
      grant: grantOf({ mode: "slim" }),
      catalog: answers(iosEntry([])),
    },
    {
      name: "catalog slimCategories absent: no line",
      grant: grantOf({ mode: "slim" }),
      catalog: answers(iosEntry()),
    },
    {
      name: "catalog without an iOS entry: no line",
      grant: grantOf({ mode: "slim" }),
      catalog: answers(androidEntry),
    },
    {
      name: "full: no line and no catalog read",
      grant: grantOf({ mode: "full" }),
      catalog: answers(iosEntry(ALL_CATEGORIES)),
      reads: 0,
    },
    {
      name: "Android: no line",
      grant: grantOf({
        mode: undefined,
        spec: { physical: false, platform: "android", model: "Pixel 8", osVersion: "16" },
      }),
      catalog: answers(iosEntry(ALL_CATEGORIES)),
      reads: 0,
    },
    {
      name: "physical: no line",
      grant: grantOf({
        mode: undefined,
        physical: true,
        spec: { physical: true, platform: "ios", model: "iPhone 17", osVersion: "26.5" },
      }),
      catalog: answers(iosEntry(ALL_CATEGORIES)),
      reads: 0,
    },
    {
      name: "catalog read rejects: no line, the grant and exit code as today",
      grant: grantOf({ mode: "slim" }),
      catalog: () => Promise.reject(new Error("catalog is down")),
    },
    {
      name: "catalog read unanswered past 2 s: no line, the command goes on",
      grant: grantOf({ mode: "slim" }),
      catalog: () => new Promise<never>(() => undefined),
      hung: true,
    },
    {
      name: "--export-env: export lines on stdout, the notice on stderr",
      grant: { ...grantOf({ mode: "slim" }), environment: { SIMLOCK_DEVICE: "device-1" } },
      catalog: answers(iosEntry(ALL_CATEGORIES)),
      named: ALL_CATEGORIES,
      extraArgs: ["--export-env"],
    },
  ])(
    "$name",
    async ({
      grant,
      catalog,
      named,
      reads = 1,
      hung = false,
      extraArgs = [],
    }: {
      grant: LeaseGrant;
      catalog: Catalog;
      named?: string[];
      reads?: number;
      hung?: boolean;
      extraArgs?: string[];
    }) => {
      const clock = new FakeClock(0);
      let catalogReads = 0;
      const output = outputCapture();
      let settled = false;
      const exitCode = runCli(
        ["lease", "--platform", "ios", "--mode", "slim", "--detach", ...extraArgs],
        output.environmentWith({
          clock,
          connectAdmin: async () =>
            fakeClient({
              requestLease: () => Promise.resolve(grant),
              getCatalog: () => {
                catalogReads += 1;
                return catalog();
              },
            }),
        }),
      ).then((code) => {
        settled = true;
        return code;
      });
      if (hung) {
        await settle();
        clock.advance(1_999);
        await settle();
        expect(settled, "the command waits out the whole 2 s").toBe(false);
        clock.advance(1);
      }
      for (let tick = 0; tick < 50 && !settled; tick += 1) await settle();
      expect(settled, "the command had not finished").toBe(true);
      expect(await exitCode).toBe(0);
      const notices = output.stderr
        .trim()
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => (JSON.parse(line) as { notice?: string }).notice)
        .filter((notice) => notice?.startsWith("slim:"));
      expect(notices).toEqual(named === undefined ? [] : [hintLine(named)]);
      expect(catalogReads).toBe(reads);
      if (extraArgs.includes("--export-env")) {
        expect(output.stdout).toBe("export SIMLOCK_DEVICE='device-1'\n");
        expect(output.stdout).not.toContain("slim:");
      } else {
        expect(JSON.parse(output.stdout.trim()).device.id).toBe(grant.device.id);
      }
    },
  );
});
