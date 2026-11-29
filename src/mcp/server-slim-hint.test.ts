import { describe, expect, it } from "vitest";
import type { LeaseGrant } from "../client/index.js";
import { leaseSimulatorOutputSchema } from "./contracts.js";
import { FakeSimlockClient, sampleGrant } from "./test-support.js";
import { call, connectedServer, text } from "./test-server.js";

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

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function slimGrant(except?: readonly string[]): LeaseGrant {
  const grant = sampleGrant();
  return {
    ...grant,
    device: {
      ...grant.device,
      mode: "slim",
      ...(except === undefined ? {} : { except: [...except] }),
    },
  };
}

function catalogOf(names: readonly string[]) {
  return {
    platforms: [
      {
        platform: "ios" as const,
        defaultRuntime: "26.5",
        modelAliases: {},
        classDefaults: {},
        modelClasses: {},
        modelRuntimes: {},
        models: [],
        runtimes: ["26.5"],
        slimCategories: [...names],
      },
    ],
  };
}

describe("MCP lease_simulator: the slim hint", () => {
  it("answers a slim iOS grant with a hint naming the categories off, in the structured result and the text, and with none otherwise", async () => {
    const hintFor = (names: readonly string[]) =>
      `slim: ${names.join(", ")} off; pass except: ["<name>"] or mode: "full"`;
    const cases: {
      name: string;
      input: Record<string, unknown>;
      grant: LeaseGrant;
      read?: () => Promise<ReturnType<typeof catalogOf>>;
      hint: string | undefined;
    }[] = [
      {
        name: "all 16",
        input: { platform: "ios", mode: "slim" },
        grant: slimGrant(),
        hint: hintFor(ALL_SIXTEEN),
      },
      {
        name: "except store",
        input: { platform: "ios", mode: "slim", except: ["store"] },
        grant: slimGrant(["store"]),
        hint: hintFor(ALL_SIXTEEN.filter((name) => name !== "store")),
      },
      {
        name: "full",
        input: { platform: "ios", mode: "full" },
        grant: sampleGrant(),
        hint: undefined,
      },
      {
        name: "Android",
        input: { platform: "android" },
        grant: {
          ...sampleGrant(),
          device: {
            ...sampleGrant().device,
            spec: { ...sampleGrant().device.spec, platform: "android" },
          },
        } as LeaseGrant,
        hint: undefined,
      },
      {
        name: "names too long for the output schema's bound: the lease still answers, without a hint",
        input: { platform: "ios", mode: "slim" },
        grant: slimGrant(),
        read: () =>
          Promise.resolve(
            catalogOf(Array.from({ length: 32 }, (_, index) => `${index}`.padStart(32, "c"))),
          ),
        hint: undefined,
      },
      {
        name: "catalog read rejects",
        input: { platform: "ios", mode: "slim" },
        grant: slimGrant(),
        read: () => Promise.reject(new Error("catalog down")),
        hint: undefined,
      },
      {
        name: "catalog read unanswered past 2 s",
        input: { platform: "ios", mode: "slim" },
        grant: slimGrant(),
        read: () => new Promise(() => undefined),
        hint: undefined,
      },
    ];
    for (const { name, input, grant, read, hint } of cases) {
      const client = new FakeSimlockClient();
      client.requestLeaseImpl = () => Promise.resolve(grant);
      client.getCatalogImpl = read ?? (() => Promise.resolve(catalogOf(ALL_SIXTEEN)));
      const { mcpClient, clock, close } = await connectedServer(client);
      try {
        let answered = false;
        const pending = call(mcpClient, "lease_simulator", input).then((result) => {
          answered = true;
          return result;
        });
        if (name.endsWith("past 2 s")) {
          // why: the bound is 2 s, so just before it the call still waits and at it the call answers.
          await settle();
          clock.advance(1_999);
          await settle();
          expect(answered, `${name}: still waiting just before 2 s`).toBe(false);
          clock.advance(1);
          await settle();
          expect(answered, `${name}: answered at 2 s`).toBe(true);
        }
        for (let tick = 0; tick < 60 && !answered; tick += 1) {
          await settle();
          clock.advance(100);
        }
        expect(answered, `${name}: the call answered`).toBe(true);
        const result = await pending;
        expect(result.isError ? text(result) : undefined, name).toBeUndefined();
        const structured = result.structuredContent as Record<string, unknown>;
        expect(structured.hint, name).toBe(hint);
        expect(JSON.parse(text(result)), name).toEqual(structured);
        const { hint: _hint, ...rest } = structured;
        expect(rest, name).toEqual(grant);
        expect(leaseSimulatorOutputSchema.parse(structured).hint, name).toBe(hint);
      } finally {
        await close();
      }
    }
  });
});
