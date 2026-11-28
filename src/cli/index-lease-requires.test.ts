import { describe, expect, it } from "vitest";
import { SimlockError } from "../contract/index.js";
import { FakeClock } from "../ports/index.js";
import { runCli } from "./index.js";
import { detachedGrant, fakeClient, outputCapture, realCliEnvironmentPorts } from "./test-index.js";
import { FakeFarm, type FarmAnswer } from "./test-remote.js";

const URL = "https://farm.example.com";
const FARM_ENV = { SIMLOCK_AGENT_ID: "agent-a", SIMLOCK_TOKEN: "slk_t", SIMLOCK_URL: URL };

async function sentLocally(flags: readonly string[]) {
  let sent: Record<string, unknown> | undefined;
  const exitCode = await runCli(
    ["lease", "--platform", "android", "--detach", ...flags],
    outputCapture().environmentWith({
      connectAdmin: async () =>
        fakeClient({
          requestLease: (input) => {
            sent = input as unknown as Record<string, unknown>;
            return Promise.resolve(detachedGrant);
          },
        }),
    }),
  );
  return { exitCode, sent };
}

async function sentToFarm(flags: readonly string[]) {
  const farm = new FakeFarm({
    "lease.request": (() => detachedGrant) as FarmAnswer,
  });
  const output = outputCapture({ ...realCliEnvironmentPorts(), clock: new FakeClock(0) }, FARM_ENV);
  const exitCode = await runCli(
    ["lease", "--platform", "android", "--detach", ...flags],
    output.environmentWith({ webSocket: farm }),
  );
  const payload = farm.requests.find(({ type }) => type === "lease.request")?.payload;
  return { exitCode, sent: payload as Record<string, unknown> | undefined };
}

describe("simlock lease --requires", () => {
  it("sends the names --requires lists, with the idempotency key under --url, none without it, prints the daemon's refusal of an empty one, and shows the flag in --help", async () => {
    const single = await sentLocally(["--requires", "bank-network"]);
    expect(single.exitCode).toBe(0);
    expect(single.sent).toMatchObject({ requires: ["bank-network"] });

    const several = await sentLocally(["--requires", "bank-network,eu-west"]);
    expect(several.sent).toMatchObject({ requires: ["bank-network", "eu-west"] });

    const none = await sentLocally([]);
    expect(none.sent).not.toHaveProperty("requires");

    const farm = await sentToFarm(["--requires", "bank-network,eu-west"]);
    expect(farm.exitCode).toBe(0);
    expect(farm.sent).toMatchObject({ requires: ["bank-network", "eu-west"] });
    expect(farm.sent?.idempotencyKey).toMatch(/\S/);

    const refusal = "requires: a capability name is 1 to 63 characters";
    let sent: Record<string, unknown> | undefined;
    const output = outputCapture();
    const exitCode = await runCli(
      ["lease", "--platform", "android", "--detach", "--requires", ""],
      output.environmentWith({
        connectAdmin: async () =>
          fakeClient({
            requestLease: (input) => {
              sent = input as unknown as Record<string, unknown>;
              return Promise.reject(
                new SimlockError("BAD_REQUEST", "protocol", refusal, {} as never),
              );
            },
          }),
      }),
    );
    expect(sent).toMatchObject({ requires: [""] });
    expect(exitCode).toBe(2);
    expect(output.stderr).toContain(refusal);
    expect(output.stderr).toContain("BAD_REQUEST");
    expect(output.stderr).not.toContain("USAGE");

    const help = outputCapture();
    expect(await runCli(["lease", "--help"], help.environmentWith())).toBe(0);
    expect(help.stdout).toContain("[--requires <capability,...>]");
  });
});
