import { describe, expect, it } from "vitest";
import { loadTestRegistry, testComponentWiring, testStateOf } from "./testing.js";

import { EventBus } from "../bus/index.js";
import { FakeClock, FakeSystemStats } from "../ports/index.js";
import type { DriverSource } from "./driver.js";
import { FakeDriver } from "./fake-driver.js";
import { Nuke } from "./nuke.js";
import { createTestEngine, type TestEngineConfig } from "../leasing/testing.js";

describe("Nuke", () => {
  it.each(["ios", "android"] as const)(
    "a %s nuke ends and deletes only that platform's leases and devices, and leaves the other platform's",
    async (platform) => {
      const other = platform === "ios" ? "android" : "ios";
      const clock = new FakeClock(1_000);
      const eventBus = new EventBus(clock);
      const registry = await loadTestRegistry({ clock, eventBus, idGenerator: sequence() });
      const drivers = {
        ios: new FakeDriver({ availableOsVersions: ["1"], clock, platform: "ios" }),
        android: new FakeDriver({ availableOsVersions: ["1"], clock, platform: "android" }),
      };
      drivers[other].setManagedReality({
        devices: [
          {
            address: "idle-address",
            deviceId: "idle",
            driverData: { fakeDeviceId: "idle" },
            runState: "running",
          },
        ],
        processes: [],
      });
      const idle = await registry.registerDevice({
        driverData: { fakeDeviceId: "idle" },
        driverDeviceId: "idle",
        provisionDuration: 0,
        spec: { physical: false, model: "Idle", osVersion: "2", platform: other },
      });
      await registry.transitionDevice(idle.id, "ready", {
        event: "device.ready",
        payload: { bootDuration: 0, deviceId: idle.id },
      });
      const engine = createTestEngine({
        ...testComponentWiring({
          clock,
          drivers: [drivers.ios, drivers.android],
          eventBus,
          registry,
        }),
        clock,
        config: roomyConfig(),
        drivers: [drivers.ios, drivers.android],
        eventBus,
        idGenerator: sequence(),
        registry,
        state: testStateOf(registry),
        systemStats: new FakeSystemStats({ cpuCount: 8, totalRamBytes: 32 * 1024 ** 3 }),
      });
      const own = await engine.request(
        { model: "Phone", osVersion: "1", platform },
        { ownerId: "own-agent", requesterId: "own-agent" },
      );
      const phone = await registry.enrollPhysical({
        apps: [],
        class: "phone",
        driverDeviceId: "PHONE",
        model: "Handset",
        osVersion: "1",
        platform,
      });
      drivers[platform].setPhysicalPresence("PHONE", true);
      const physical = await engine.request(
        { model: "Handset", physical: true, platform },
        { ownerId: "phone-agent", requesterId: "phone-agent" },
      );
      await registry.enrollPhysical({
        apps: [],
        class: "phone",
        driverDeviceId: "AWAY",
        model: "Away",
        osVersion: "1",
        platform: other,
      });
      drivers[other].setPhysicalPresence("AWAY", true);
      const away = await engine.request(
        { model: "Away", physical: true, platform: other },
        { ownerId: "away-agent", requesterId: "away-agent" },
      );
      const waiting = engine
        .request(
          { model: "Away", physical: true, platform: other },
          { ownerId: "waiting-agent", requesterId: "waiting-agent" },
        )
        .catch((error: unknown) => error);
      await flush();
      const foreign = await engine.request(
        { model: "Phone", osVersion: "1", platform: other },
        { ownerId: "other-agent", requesterId: "other-agent" },
      );

      // why: another path deletes the other platform's idle device while the nuke runs; the report lists only this platform's devices.
      let idleDuringNuke: string | undefined;
      const executor = {
        nuke: async (deleteDevices: boolean, only?: "ios" | "android") => {
          const result = await engine.nuke(deleteDevices, only);
          idleDuringNuke = registry.snapshot.devices.find((d) => d.id === idle.id)?.state;
          await registry.markDeviceMissing(idle.id, "test");
          return result;
        },
      };
      const report = await new Nuke({ executor, registry }).run({
        deleteDevices: true,
        platform,
      });

      expect(await waiting).toMatchObject({ name: "NukeCancelledError" });
      expect(report.releasedLeaseIds.toSorted()).toEqual(
        [own.lease.id, physical.lease.id].toSorted(),
      );
      expect(registry.snapshot.devices.find((d) => d.id === phone.id)?.state).toBe("ready");
      expect(report.deletedDevices).toEqual([own.device.id]);
      expect(registry.snapshot.leases.map((lease) => lease.id).toSorted()).toEqual(
        [foreign.lease.id, away.lease.id].toSorted(),
      );
      const stateOf = (id: string) => registry.snapshot.devices.find((d) => d.id === id)?.state;
      expect(stateOf(foreign.device.id)).toBe("leased");
      expect(idleDuringNuke).toBe("ready");
      expect(
        drivers[other].calls.filter((call) => ["shutdown", "destroy"].includes(call.operation)),
      ).toEqual([]);
    },
  );

  it.each(["ios", "android"] as const)(
    "a %s nuke with --delete-devices deletes only that platform's seeds and baselines, and without it deletes nothing",
    async (platform) => {
      const other = platform === "ios" ? "android" : "ios";
      const clock = new FakeClock(1_000);
      const eventBus = new EventBus(clock);
      const registry = await loadTestRegistry({ clock, eventBus, idGenerator: sequence() });
      const state = testStateOf(registry);
      const drivers = {
        ios: new FakeDriver({ clock, platform: "ios" }),
        android: new FakeDriver({ clock, platform: "android" }),
      };
      const source = (id: string, kind: "seed" | "baseline"): DriverSource => ({
        id,
        kind,
        model: "Phone",
        osVersion: "1",
      });
      for (const name of ["ios", "android"] as const) {
        drivers[name].setSources([
          source(`${name}-seed`, "seed"),
          { ...source(`${name}-orphan`, "seed"), orphan: true },
          source(`${name}-baseline`, "baseline"),
        ]);
        state.database
          .prepare(
            "INSERT INTO baselines (name, version, platform, model, os_version, mode, saved_at, source_id) VALUES (?, 1, ?, 'Phone', '1', 'full', 'now', ?)",
          )
          .run(`${name}-checkout`, name, `${name}-baseline`);
      }
      const engine = createTestEngine({
        ...testComponentWiring({
          clock,
          drivers: [drivers.ios, drivers.android],
          eventBus,
          registry,
        }),
        clock,
        config: config(),
        drivers: [drivers.ios, drivers.android],
        eventBus,
        idGenerator: sequence(),
        registry,
        state,
        systemStats: new FakeSystemStats({ cpuCount: 8, totalRamBytes: 32 * 1024 ** 3 }),
      });
      const sourceIds = async () => ({
        ios: (await drivers.ios.listSources()).map((entry) => entry.id),
        android: (await drivers.android.listSources()).map((entry) => entry.id),
      });
      const everything = await sourceIds();

      const plain = await new Nuke({ executor: engine, registry }).run({
        deleteDevices: false,
        platform,
      });
      expect(plain.removedBaselines).toEqual([]);
      expect(await sourceIds()).toEqual(everything);

      const report = await new Nuke({ executor: engine, registry }).run({
        deleteDevices: true,
        platform,
      });

      expect(report.removedBaselines).toEqual([`${platform}-checkout`]);
      expect(await sourceIds()).toEqual({
        ...everything,
        [platform]: [`${platform}-orphan`],
      });
      expect(
        state.database
          .prepare("SELECT name FROM baselines")
          .all()
          .map((row) => row.name),
      ).toEqual([`${other}-checkout`]);
    },
  );

  it.each(["ios", "android"] as const)(
    "a %s nuke forgets only that platform's learned kinds, a baseline kind included",
    async (platform) => {
      const other = platform === "ios" ? "android" : "ios";
      const clock = new FakeClock(1_000);
      const eventBus = new EventBus(clock);
      const registry = await loadTestRegistry({ clock, eventBus, idGenerator: sequence() });
      const state = testStateOf(registry);
      const drivers = [
        new FakeDriver({ clock, platform: "ios" }),
        new FakeDriver({ clock, platform: "android" }),
      ];
      for (const kindPlatform of ["ios", "android"]) {
        for (const baseline of ["", `${kindPlatform}-checkout`]) {
          state.database
            .prepare(
              "INSERT INTO warm_kinds (platform, model, os_version, mode, image_tag, baseline, last_leased_at) VALUES (?, 'Phone', '1', 'full', '', ?, 1)",
            )
            .run(kindPlatform, baseline);
        }
      }
      const engine = createTestEngine({
        ...testComponentWiring({ clock, drivers, eventBus, registry }),
        clock,
        config: config(),
        drivers,
        eventBus,
        idGenerator: sequence(),
        registry,
        state,
        systemStats: new FakeSystemStats({ cpuCount: 8, totalRamBytes: 32 * 1024 ** 3 }),
      });

      await new Nuke({ executor: engine, registry }).run({ deleteDevices: false, platform });

      expect(
        state.database
          .prepare("SELECT platform, baseline FROM warm_kinds ORDER BY baseline")
          .all()
          .map((row) => [row.platform, row.baseline]),
      ).toEqual([
        [other, ""],
        [other, `${other}-checkout`],
      ]);
    },
  );

  it("destroys every registry device and never targets a foreign device", async () => {
    const clock = new FakeClock(1_000);
    const eventBus = new EventBus(clock);
    const registry = await loadTestRegistry({
      clock,
      eventBus,
      idGenerator: sequence(),
    });
    const driver = new FakeDriver({ clock, platform: "ios" });
    driver.setManagedReality({
      devices: [
        {
          address: "managed-address",
          deviceId: "managed",
          driverData: { fakeDeviceId: "managed" },
          runState: "running",
        },
        {
          address: "foreign-address",
          deviceId: "foreign",
          driverData: { fakeDeviceId: "foreign" },
          runState: "running",
        },
      ],
      processes: [],
    });
    const device = await registry.registerDevice({
      driverData: { fakeDeviceId: "managed" },
      driverDeviceId: "managed",
      provisionDuration: 0,
      spec: { physical: false, model: "Phone", osVersion: "1", platform: "ios" },
    });
    await registry.transitionDevice(device.id, "ready", {
      event: "device.ready",
      payload: { bootDuration: 0, deviceId: device.id },
    });
    const engine = createTestEngine({
      ...testComponentWiring({
        clock: clock,
        drivers: [driver],
        eventBus: eventBus,
        registry: registry,
      }),
      clock,
      config: config(),
      drivers: [driver],
      eventBus,
      idGenerator: sequence(),
      registry,
      state: testStateOf(registry),
      systemStats: new FakeSystemStats({
        cpuCount: 8,
        totalRamBytes: 32 * 1024 ** 3,
      }),
    });

    await new Nuke({ executor: engine, registry }).run({ deleteDevices: true });

    expect(registry.snapshot.devices[0]?.state).toBe("deleted");
    expect(driver.calls.filter((call) => call.operation === "destroy")).toEqual([
      expect.objectContaining({ arguments: [expect.objectContaining({ deviceId: "managed" })] }),
    ]);
    expect(driver.calls.flatMap((call) => call.arguments)).not.toContainEqual(
      expect.objectContaining({ deviceId: "foreign" }),
    );
  });

  it("with delete, deletes a device an earlier process left provisioning, reports it, and frees its slot for the next lease", async () => {
    const clock = new FakeClock(1_000);
    const eventBus = new EventBus(clock);
    const registry = await loadTestRegistry({
      clock,
      eventBus,
      idGenerator: sequence(),
    });
    const driver = new FakeDriver({ availableOsVersions: ["1"], clock, platform: "android" });
    driver.setManagedReality({
      devices: [
        {
          address: "stalled-address",
          deviceId: "stalled",
          driverData: { fakeDeviceId: "stalled" },
          runState: "stopped",
        },
      ],
      processes: [],
    });
    const stalled = await registry.registerDevice({
      driverData: { fakeDeviceId: "stalled" },
      driverDeviceId: "stalled",
      provisionDuration: 0,
      spec: { physical: false, model: "Phone", osVersion: "1", platform: "android" },
    });
    expect(registry.snapshot.devices).toMatchObject([{ id: stalled.id, state: "provisioning" }]);
    const engine = createTestEngine({
      ...testComponentWiring({
        clock: clock,
        drivers: [driver],
        eventBus: eventBus,
        registry: registry,
      }),
      clock,
      config: config(),
      drivers: [driver],
      eventBus,
      idGenerator: sequence(),
      registry,
      state: testStateOf(registry),
      systemStats: new FakeSystemStats({
        cpuCount: 8,
        totalRamBytes: 32 * 1024 ** 3,
      }),
    });

    const report = await new Nuke({ executor: engine, registry }).run({ deleteDevices: true });

    expect(registry.snapshot.devices.find((device) => device.id === stalled.id)?.state).toBe(
      "deleted",
    );
    expect(report.deletedDevices).toEqual([stalled.id]);
    expect(driver.calls.filter((call) => call.operation === "destroy")).toEqual([
      expect.objectContaining({ arguments: [expect.objectContaining({ deviceId: "stalled" })] }),
    ]);
    const grant = await engine.request(
      { model: "Phone", osVersion: "1", platform: "android" },
      { ownerId: "agent", requesterId: "agent" },
    );
    expect(grant.device.id).not.toBe(stalled.id);
    expect(registry.snapshot.devices.find((device) => device.id === grant.device.id)?.state).toBe(
      "leased",
    );
  });

  it("with --delete-devices deletes quarantined virtual devices, one waiting for a retry and one stranded", async () => {
    const clock = new FakeClock(1_000);
    const eventBus = new EventBus(clock);
    const registry = await loadTestRegistry({
      clock,
      eventBus,
      idGenerator: sequence(),
    });
    const driver = new FakeDriver({ clock, platform: "ios" });
    driver.setManagedReality({
      devices: ["waiting", "stranded"].map((deviceId) => ({
        address: `${deviceId}-address`,
        deviceId,
        driverData: { fakeDeviceId: deviceId },
        runState: "running" as const,
      })),
      processes: [],
    });
    const quarantined = [];
    for (const deviceId of ["waiting", "stranded"]) {
      const device = await registry.registerDevice({
        driverData: { fakeDeviceId: deviceId },
        driverDeviceId: deviceId,
        provisionDuration: 0,
        spec: { physical: false, model: "Phone", osVersion: "1", platform: "ios" },
      });
      await registry.enterQuarantine(device.id, 31_000, { kind: "delete-failed" });
      quarantined.push(device.id);
    }
    const [waitingId, strandedId] = quarantined;
    await registry.strandQuarantine(strandedId!, 3);
    const engine = createTestEngine({
      ...testComponentWiring({
        clock: clock,
        drivers: [driver],
        eventBus: eventBus,
        registry: registry,
      }),
      clock,
      config: config(),
      drivers: [driver],
      eventBus,
      idGenerator: sequence(),
      registry,
      state: testStateOf(registry),
      systemStats: new FakeSystemStats({
        cpuCount: 8,
        totalRamBytes: 32 * 1024 ** 3,
      }),
    });
    expect(registry.snapshot.devices).toMatchObject([
      { id: waitingId, state: "quarantined", quarantineNextRetryAt: 31_000 },
      { id: strandedId, state: "quarantined", quarantineAttempts: 3 },
    ]);

    const result = await new Nuke({ executor: engine, registry }).run({ deleteDevices: true });

    expect(result.deletedDevices).toEqual([waitingId, strandedId]);
    expect(registry.snapshot.devices).toMatchObject([
      { id: waitingId, state: "deleted" },
      { id: strandedId, state: "deleted" },
    ]);
    for (const device of registry.snapshot.devices) {
      expect(device).not.toHaveProperty("quarantineAttempts");
      expect(device).not.toHaveProperty("quarantineNextRetryAt");
      expect(device).not.toHaveProperty("quarantinedAt");
    }
    expect(
      driver.calls.filter((call) => call.operation === "destroy").flatMap((call) => call.arguments),
    ).toEqual([
      expect.objectContaining({ deviceId: "waiting" }),
      expect.objectContaining({ deviceId: "stranded" }),
    ]);
  });

  it("waits for a blocked release shutdown before deleting the registry-owned device", async () => {
    const clock = new FakeClock(1_000);
    const eventBus = new EventBus(clock);
    const registry = await loadTestRegistry({
      clock,
      eventBus,
      idGenerator: sequence(),
    });
    const driver = new FakeDriver({
      availableOsVersions: ["1"],
      clock,
      latencyMs: { shutdown: 20 },
      platform: "ios",
    });
    const engine = createTestEngine({
      ...testComponentWiring({
        clock: clock,
        drivers: [driver],
        eventBus: eventBus,
        registry: registry,
      }),
      clock,
      config: config(),
      drivers: [driver],
      eventBus,
      idGenerator: sequence(),
      registry,
      state: testStateOf(registry),
      systemStats: new FakeSystemStats({
        cpuCount: 8,
        totalRamBytes: 32 * 1024 ** 3,
      }),
    });
    const grant = await engine.request(
      { model: "Phone", osVersion: "1", platform: "ios" },
      { ownerId: "agent", requesterId: "agent" },
    );

    const release = engine.release(grant.lease.id, "explicit");
    await flush();
    expect(registry.snapshot.devices).toMatchObject([{ id: grant.device.id, state: "reclaiming" }]);

    let nukeComplete = false;
    const nuke = engine.nuke(true).then((result) => {
      nukeComplete = true;
      return result;
    });
    await flush();
    expect(nukeComplete).toBe(false);

    clock.advance(20);
    await release;
    await expect(nuke).resolves.toEqual({ releasedLeaseIds: [], removedBaselines: [] });
    expect(registry.snapshot.devices).toMatchObject([{ id: grant.device.id, state: "deleted" }]);

    clock.advance(100);
    await flush();
    expect(registry.snapshot.devices).toMatchObject([{ id: grant.device.id, state: "deleted" }]);
    expect(
      registry.snapshot.devices.some(
        (device) => device.state === "ready" || device.state === "shutdown",
      ),
    ).toBe(false);
  });
});

async function flush(): Promise<void> {
  for (let count = 0; count < 100; count += 1) await Promise.resolve();
}

function sequence() {
  let next = 1;
  return { generate: () => `${next++}` };
}

function roomyConfig(): TestEngineConfig {
  const base = config();
  return {
    ...base,
    capacity: {
      strategy: "resource",
      config: {
        limits: {
          android: { maxDevices: 2, maxRunning: 2 },
          ios: { maxDevices: 2, maxRunning: 2 },
          maxRunning: 4,
        },
        ramBudget: { androidBytesPerDevice: 1, iosBytesPerDevice: 1 },
      },
    },
  };
}

function config(): TestEngineConfig {
  return {
    android: { virtualDevices: true },
    devices: { autoEnroll: false, deletedRetentionMs: 3_600_000 },
    diskPressure: { freeBytesThreshold: 0 },
    ios: { modes: ["slim", "full"], virtualDevices: true },
    health: {
      enabled: true,
      maxConcurrentRecoveries: 1,
      maxRecoveryAttempts: 3,
      probeIntervalMs: 30_000,
      recoveryBackoffMs: 5_000,
      stableObservations: 2,
    },
    stalledTransition: { thresholdMultiplier: 3, minimumThresholdMs: 60_000 },
    idle: { deleteAfterMs: 10, shutdownAfterMs: 5 },
    lease: {
      defaultTtlMs: 60_000,
      maxTtlMs: 3_600_000,
      identity: { ios: "reusable", android: "reusable" },
      requestRetentionMs: 600_000,
      endedIdRetentionMs: 600_000,
      maxRequestRecords: 10_000,
      maxPerRequester: 1,
      endWaitMs: 600_000,
    },
    capacity: {
      strategy: "resource",
      config: {
        limits: {
          android: { maxDevices: 1, maxRunning: 1 },
          ios: { maxDevices: 1, maxRunning: 1 },
          maxRunning: 1 + 1,
        },
        ramBudget: { androidBytesPerDevice: 1, iosBytesPerDevice: 1 },
      },
    },
    warmPool: {
      enabled: true,
      maxConcurrentBoots: 1,
      refillDelayMs: 0,
      reserveRunning: { android: 0, ios: 0 },
      targets: [],
      quarantine: {
        maxRetries: 3,
        maxRetryBackoffMs: 300_000,
        retryBackoffMs: 30_000,
        retryBackoffMultiplier: 2,
      },
    },
  };
}
