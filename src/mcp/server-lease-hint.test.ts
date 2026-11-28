import { describe, expect, it } from "vitest";
import type { CatalogGetOutput, LeaseGrant } from "../client/index.js";
import { leaseSimulatorOutputSchema } from "./contracts.js";
import { FakeSimlockClient, sampleGrant } from "./test-support.js";
import { call, connectedServer, text } from "./test-server.js";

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

const catalogOf = (platform: "ios" | "android"): CatalogGetOutput => ({
  platforms: [
    {
      platform,
      models: [],
      runtimes: [],
      modelAliases: {},
      classDefaults: {},
      modelClasses: {},
      modelRuntimes: {},
      ...(platform === "ios" ? { slimCategories: ALL_CATEGORIES } : {}),
    },
  ],
});

const hintLine = (names: readonly string[]): string =>
  `slim: ${names.join(", ")} off; pass except: ["<name>"] or mode: "full"`;

const slim = (except?: string[]): LeaseGrant => {
  const grant = sampleGrant();
  return { ...grant, device: { ...grant.device, mode: "slim", ...(except ? { except } : {}) } };
};

describe("lease_simulator: a slim iOS lease says which categories are off", () => {
  it.each([
    {
      name: "slim, catalog names all 16: hint names 16",
      grant: slim(),
      input: { platform: "ios", mode: "slim" },
      named: ALL_CATEGORIES,
    },
    {
      name: "slim keeping store: hint names all but store",
      grant: slim(["store"]),
      input: { platform: "ios", mode: "slim", except: ["store"] },
      named: ALL_CATEGORIES.filter((name) => name !== "store"),
    },
    {
      name: "slim keeping 15 of 16: hint names the 1 left",
      grant: slim(ALL_CATEGORIES.slice(1)),
      input: { platform: "ios", mode: "slim", except: ALL_CATEGORIES.slice(1) },
      named: ALL_CATEGORIES.slice(0, 1),
    },
    {
      name: "slim keeping 11 of 16: hint names the 5 left",
      grant: slim(ALL_CATEGORIES.slice(5)),
      input: { platform: "ios", mode: "slim", except: ALL_CATEGORIES.slice(5) },
      named: ALL_CATEGORIES.slice(0, 5),
    },
    {
      name: "full: no hint, no catalog read",
      grant: sampleGrant(),
      input: { platform: "ios", mode: "full" },
      reads: 0,
    },
    {
      name: "Android: no hint, no catalog read",
      grant: (() => {
        const grant = sampleGrant();
        return {
          ...grant,
          device: {
            ...grant.device,
            spec: {
              physical: false,
              platform: "android" as const,
              model: "Pixel 8",
              osVersion: "16",
            },
          },
        };
      })(),
      input: { platform: "android" },
      reads: 0,
    },
    {
      name: "catalog read rejects: no hint, the call succeeds",
      grant: slim(),
      input: { platform: "ios", mode: "slim" },
      catalog: () => Promise.reject(new Error("catalog is down")),
    },
    {
      name: "catalog read unanswered past 2 s: no hint",
      grant: slim(),
      input: { platform: "ios", mode: "slim" },
      catalog: () => new Promise<never>(() => undefined),
      hung: true,
    },
  ] as {
    name: string;
    grant: LeaseGrant;
    input: Record<string, unknown>;
    named?: string[];
    reads?: number;
    catalog?: () => Promise<CatalogGetOutput>;
    hung?: boolean;
  }[])("$name", async ({ grant, input, named, reads = 1, catalog, hung = false }) => {
    const client = new FakeSimlockClient();
    let catalogReads = 0;
    client.requestLeaseImpl = () => Promise.resolve(grant);
    client.getCatalogImpl = () => {
      catalogReads += 1;
      return (catalog ?? (() => Promise.resolve(catalogOf("ios"))))();
    };
    const { mcpClient, clock, close } = await connectedServer(client);
    try {
      let settled = false;
      const pending = call(mcpClient, "lease_simulator", input).then((result) => {
        settled = true;
        return result;
      });
      const idle = () => new Promise((resolve) => setTimeout(resolve, 0));
      if (hung) {
        await idle();
        clock.advance(1_999);
        await idle();
        expect(settled, "the call waits out the whole 2 s").toBe(false);
        clock.advance(1);
      }
      for (let tick = 0; tick < 50 && !settled; tick += 1) await idle();
      expect(settled, "the call had not answered").toBe(true);
      const result = await pending;
      expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
      const { hint, ...rest } = result.structuredContent as { hint?: string };
      expect(hint).toBe(named === undefined ? undefined : hintLine(named));
      expect(rest).toEqual(JSON.parse(JSON.stringify(grant)));
      expect(leaseSimulatorOutputSchema.safeParse(result.structuredContent).success).toBe(true);
      expect(JSON.parse(text(result))).toEqual(result.structuredContent);
      expect(catalogReads).toBe(reads);
    } finally {
      await close();
    }
  });
});
