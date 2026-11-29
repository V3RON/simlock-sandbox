import { describe, expect, it } from "vitest";
import type { CatalogGetOutput, LeaseGrant } from "../simlock-client/client.js";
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
            mode: undefined,
            spec: { ...detachedGrant.device.spec, platform: "android" },
          },
        } as LeaseGrant,
        catalog: iosCatalog(ALL_SIXTEEN),
        line: undefined,
        catalogCalls: 0,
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
    for (const { name, args, platform, grant, catalog, line, catalogCalls } of cases) {
      const output = outputCapture();
      let catalogReads = 0;
      const exitCode = await runCli(
        ["lease", "--platform", platform ?? "ios", ...args, "--detach"],
        output.environmentWith({
          connectAdmin: async () =>
            fakeClient({
              getCatalog: () => {
                catalogReads += 1;
                return Promise.resolve(catalog);
              },
              requestLease: () => Promise.resolve(grant),
            }),
        }),
      );
      expect(exitCode, name).toBe(0);
      expect(JSON.parse(output.stdout), name).toMatchObject({ device: { id: grant.device.id } });
      expect(slimNotices(output.stderr), name).toEqual(line === undefined ? [] : [line]);
      expect(catalogReads, name).toBe(catalogCalls);
    }
  });
});
