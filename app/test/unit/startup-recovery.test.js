"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { resolveStartupMode, STARTUP_RECOVERY_BUDGET_MS } = require("../../main/dist/electron/core/network/startup-service-readiness");
const { homePage } = require("../fixtures/home-page");

test("an installed helper that answers within the recovery window selects service mode once", async () => {
    let clock = 0;
    const seen = [];
    const decision = await resolveStartupMode({
        statusService: async () => seen.push(clock) < 2 ? "Unknown" : "Active",
        activeStatus: "Active",
        tunRequested: true,
        now: () => clock,
        sleep: async milliseconds => { clock += milliseconds; },
        deadline: STARTUP_RECOVERY_BUDGET_MS
    });
    assert.equal(decision.mode, "service");
    assert.deepEqual(seen, [0, 500]);
});

test("TUN startup does not fall back to a local core when the helper stays silent or rejects authentication", async () => {
    let clock = 0;
    const silent = await resolveStartupMode({
        statusService: async () => "Unknown",
        activeStatus: "Active",
        tunRequested: true,
        now: () => clock,
        sleep: async milliseconds => { clock += milliseconds; },
        deadline: 1000
    });
    assert.equal(silent.mode, "blocked");
    assert.equal(silent.stage, "service-unresponsive");
    assert.ok(clock <= 1000);
    const auth = await resolveStartupMode({
        statusService: async () => "AuthFailed",
        activeStatus: "Active",
        tunRequested: true,
        now: () => 0,
        sleep: async () => { throw new Error("authentication must not be retried"); },
        deadline: 1000
    });
    assert.equal(auth.mode, "blocked");
    assert.equal(auth.stage, "service-auth");
    const open = await resolveStartupMode({
        statusService: async () => "Unknown",
        activeStatus: "Active",
        tunRequested: false,
        now: () => clock,
        sleep: async milliseconds => { clock += milliseconds; },
        deadline: clock + 1000
    });
    assert.equal(open.mode, "local");
});

test("startup keeps TUN selected, starts one core, and does not resend an accepted profile", async () => {
    let clock = 0;
    let polls = 0;
    const starts = [];
    const page = homePage({
        now: () => clock,
        sleep: async milliseconds => { clock += milliseconds; },
        serviceStatus: async () => ++polls < 3 ? "Unknown" : "Active",
        serviceActiveStatus: "Active"
    });
    let attempts = 0;
    const vm = {
        ...page.data(), ...page.methods, isInitializing: true, isLaunching: true, isTunEnable: true,
        settings: { proxyCore: "clash" },
        setIsLaunching() {}, setClashStatus() {},
        setIsLocalMode({ isLocal }) { this.isLocalMode = isLocal; },
        appendError() { throw new Error("helper recovery should succeed"); },
        async killClashCore() {},
        async spawnClash(options) { starts.push([this.isLocalMode, options.deadline]); },
        async refreshProfile() {
            attempts += 1;
            return attempts === 1 ? { success: false, message: "controller rejected the first profile" } : { success: true };
        }
    };
    assert.equal(await vm.handlerRestartClash({ initializing: true, deadline: 45000 }), true);
    assert.deepEqual(starts, [[false, 45000]]);
    assert.equal(vm.isTunEnable, true);
    const applied = await vm.applyAcceptedStartupProfile(clock + 1000);
    assert.equal(applied.success, true);
    assert.equal(attempts, 2);
    const accepted = await vm.applyAcceptedStartupProfile(clock + 1000);
    assert.equal(accepted.success, true);
    assert.equal(attempts, 3);
});

test("a helper that never answers leaves TUN unchanged and releases the startup lock", async () => {
    let clock = 0;
    const errors = [];
    const page = homePage({
        now: () => clock,
        sleep: async milliseconds => { clock += milliseconds; },
        serviceStatus: async () => "Unknown",
        serviceActiveStatus: "Active",
        getLanguage: () => new Proxy({}, { get: (_target, key) => () => key })
    });
    const vm = {
        ...page.data(), ...page.methods, isInitializing: true, isLaunching: true, isTunEnable: true,
        settings: { proxyCore: "mihomo" },
        setIsLaunching({ isLaunching }) { this.isLaunching = isLaunching; },
        setClashStatus() {},
        setIsLocalMode() { throw new Error("local mode must not replace a missing TUN helper"); },
        appendError({ error }) { errors.push(error); },
        async killClashCore() {},
        async spawnClash() { throw new Error("a second core must not start"); }
    };
    assert.equal(await vm.handlerRestartClash({ initializing: true, deadline: 1000 }), false);
    assert.equal(vm.startupBlocked, true);
    assert.equal(vm.isTunEnable, true);
    assert.equal(vm.isLaunching, false);
    assert.equal(vm.isCoreRestarting, false);
    assert.deepEqual(errors, ["startupServiceUnresponsive"]);
});
