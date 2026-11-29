import { describe, expect, it } from "vitest";
import type { CatalogGetOutput, LeaseGrant } from "../simlock-client/client.js";
import { FakeClock } from "../ports/index.js";
import { runCli } from "./index.js";
import { detachedGrant, fakeClient, outputCapture, settle } from "./test-index.js";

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

// why: the catalog bound is 2 s, so a hung read must still hold the command just before it and release it at it.
async function driveClock(clock: FakeClock, isDone: () => boolean, name: string): Promise<void> {
  if (name.endsWith("past 2 s")) {
    await settle();
    clock.advance(1_999);
    await settle();
    expect(isDone(), `${name}: still waiting just before 2 s`).toBe(false);
    clock.advance(1);
    await settle();
    expect(isDone(), `${name}: answered at 2 s`).toBe(true);
  }
  for (let tick = 0; tick < 60 && !isDone(); tick += 1) {
    await settle();
    clock.advance(100);
  }
}

describe("simlock lease: the slim hint line", () => {
  it("prints one stderr notice naming the categories a slim iOS lease has off, after the grant, and none otherwise", async () => {
    const slimLine = (names: readonly string[]) =>
      `slim: ${names.join(", ")} off; use --except <name> or --mode full`;
    const withoutSiri = ALL_SIXTEEN.filter((name) => name !== "siri");
    const noIosEntry: CatalogGetOutput = {
      platforms: [{ ...iosCatalog(ALL_SIXTEEN).platforms[0]!, platform: "android" }],
    };
    const cases: {
      name: string;
      args: string[];
      platform?: string;
      read?: () => Promise<CatalogGetOutput>;
      stdoutHas?: string;
      grant: LeaseGrant;
      catalog: CatalogGetOutput;
      line: string | undefined;
      catalogCalls: number;
    }[] = [
      {
        name: "all 16, no except",
        args: [],
        grant: slimGrant(),
        catalog: iosCatalog(ALL_SIXTEEN),
        line: slimLine(ALL_SIXTEEN),
        catalogCalls: 1,
      },
      {
        name: "except siri",
        args: ["--except", "siri"],
        grant: slimGrant(["siri"]),
        catalog: iosCatalog(ALL_SIXTEEN),
        line: slimLine(withoutSiri),
        catalogCalls: 1,
      },
      {
        name: "a category name with a control character prints escaped",
        args: [],
        grant: slimGrant(),
        catalog: iosCatalog(["si\u001bri", "store"]),
        line: slimLine(["si\\u001bri", "store"]),
        catalogCalls: 1,
      },
      {
        name: "except covers the list",
        args: ["--except", "siri,store"],
        grant: slimGrant(["siri", "store"]),
        catalog: iosCatalog(["siri", "store"]),
        line: undefined,
        catalogCalls: 1,
      },
      {
        name: "catalog slimCategories empty",
        args: [],
        grant: slimGrant(),
        catalog: iosCatalog([]),
        line: undefined,
        catalogCalls: 1,
      },
      {
        name: "catalog slimCategories absent",
        args: [],
        grant: slimGrant(),
        catalog: {
          platforms: [{ ...iosCatalog([]).platforms[0]!, slimCategories: undefined }],
        } as CatalogGetOutput,
        line: undefined,
        catalogCalls: 1,
      },
      {
        name: "no iOS catalog entry",
        args: [],
        grant: slimGrant(),
        catalog: noIosEntry,
        line: undefined,
        catalogCalls: 1,
      },
      {
        name: "full",
        args: ["--mode", "full"],
        grant: detachedGrant,
        catalog: iosCatalog(ALL_SIXTEEN),
        line: undefined,
        catalogCalls: 0,
      },
      {
        name: "Android",
        args: [],
        platform: "android",
        grant: {
          ...detachedGrant,
          device: {
            ...detachedGrant.device,
            spec: { ...detachedGrant.device.spec, platform: "android" },
          },
        } as LeaseGrant,
        catalog: iosCatalog(ALL_SIXTEEN),
        line: undefined,
        catalogCalls: 0,
      },
      {
        name: "catalog read rejects",
        args: [],
        grant: slimGrant(),
        catalog: iosCatalog(ALL_SIXTEEN),
        read: () => Promise.reject(new Error("catalog down")),
        line: undefined,
        catalogCalls: 1,
      },
      {
        name: "catalog read unanswered past 2 s",
        args: [],
        grant: slimGrant(),
        catalog: iosCatalog(ALL_SIXTEEN),
        read: () => new Promise<CatalogGetOutput>(() => undefined),
        line: undefined,
        catalogCalls: 1,
      },
      {
        name: "export-env",
        args: ["--export-env"],
        grant: { ...slimGrant(), environment: { SIMLOCK_DEVICE: "device-1" } },
        catalog: iosCatalog(ALL_SIXTEEN),
        line: slimLine(ALL_SIXTEEN),
        catalogCalls: 1,
        stdoutHas: "export SIMLOCK_DEVICE='device-1'",
      },
      {
        name: "physical",
        args: ["--physical"],
        grant: {
          ...detachedGrant,
          device: {
            ...detachedGrant.device,
            physical: true,
            spec: { ...detachedGrant.device.spec, physical: true },
            class: "phone",
          },
        } as LeaseGrant,
        catalog: iosCatalog(ALL_SIXTEEN),
        line: undefined,
        catalogCalls: 0,
      },
    ];
    for (const {
      name,
      args,
      platform,
      grant,
      catalog,
      read,
      line,
      catalogCalls,
      stdoutHas,
    } of cases) {
      const output = outputCapture();
      const clock = new FakeClock(0);
      let catalogReads = 0;
      let finished = false;
      let stdoutAtRead: string | undefined;
      const exit = runCli(
        ["lease", "--platform", platform ?? "ios", ...args, "--detach"],
        output.environmentWith({
          clock,
          connectAdmin: async () =>
            fakeClient({
              getCatalog: () => {
                catalogReads += 1;
                stdoutAtRead = output.stdout;
                return read === undefined ? Promise.resolve(catalog) : read();
              },
              requestLease: () => Promise.resolve(grant),
            }),
        }),
      ).then((code) => {
        finished = true;
        return code;
      });
      await driveClock(clock, () => finished, name);
      expect(finished, `${name}: the command went on`).toBe(true);
      expect(await exit, name).toBe(0);
      expect(output.stdout, name).toContain(stdoutHas ?? `"id":"${grant.device.id}"`);
      expect(slimNotices(output.stderr), name).toEqual(line === undefined ? [] : [line]);
      expect(catalogReads, name).toBe(catalogCalls);
      if (catalogCalls > 0) {
        expect(stdoutAtRead, `${name}: the grant is printed before the hint is read`).toContain(
          stdoutHas ?? `"id":"${grant.device.id}"`,
        );
      }
    }
  });
});
