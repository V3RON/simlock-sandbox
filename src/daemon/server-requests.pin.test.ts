import { afterEach, describe, expect, it, vi } from "vitest";
import { Dispatcher } from "./dispatcher.js";
import { createClient, createHarness, hello, stopTestDaemons } from "./test-server.js";

afterEach(() => {
  vi.restoreAllMocks();
  return stopTestDaemons();
});

const ONE_CALL_OPERATIONS = [
  "lease.renew",
  "lease.cancel",
  "lease.get",
  "lease.list",
  "status.get",
  "list.get",
  "catalog.get",
  "cleanup.run",
  "doctor.run",
  "nuke.run",
  "warm.forget",
  "baseline.list",
  "baseline.remove",
  "baseline.save",
  "events.replay",
  "usage.get",
  "inbox.get",
  "events.subscribe",
  "events.unsubscribe",
  "driver.passthrough",
  "device.rotate",
  "relay.cancel",
  "config.get",
  "identity.get",
  "token.create",
  "token.list",
  "token.revoke",
  "worker.list",
  "worker.drain",
  "worker.undrain",
  "worker.remove",
  "worker.update",
  "alerts.test",
  "component.list",
  "component.remove",
  "device.add",
  "device.remove",
] as const;

describe("DaemonServer socket requests (pin)", () => {
  it("hands every one-call operation to the dispatcher under its own name with the frame's payload as sent", async () => {
    const dispatch = vi.spyOn(Dispatcher.prototype, "dispatch").mockResolvedValue({} as never);
    const harness = await createHarness();
    const client = await createClient(harness.socketPath);
    await hello(client);
    dispatch.mockClear();

    const answers = [];
    for (const operation of ONE_CALL_OPERATIONS) {
      answers.push((await client.request(operation, { pinned: operation })).ok);
    }

    expect(answers).toEqual(ONE_CALL_OPERATIONS.map(() => true));
    expect(dispatch.mock.calls.map(([operation, input]) => ({ input, operation }))).toEqual(
      ONE_CALL_OPERATIONS.map((operation) => ({ input: { pinned: operation }, operation })),
    );
    await client.close();
  });
});
