"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createLoginItemController } = require("../../main/dist/electron/features/application/login-item-controller");
const { LOGIN_ITEM_NAME } = require("../../main/dist/electron/features/application/windows-login-item");
const { createGeneralPageWorkflow } = require("../../main/dist/electron/features/clash-core/general-page-workflow");
const { createTranslator } = require("../../main/dist/electron/core/i18n/language");

const exe = "C:\\Program Files\\Clash for Windows\\Clash for Windows.exe";

function memoryRegistry(initial = {}) {
    const runs = new Map(Object.entries(initial.runs || {}));
    let approved = initial.approved === undefined ? null : initial.approved;
    const calls = [];
    return {
        calls,
        readRun: name => runs.get(name) || "",
        readApproved: () => approved,
        writeRun(name, value) { calls.push(["write", name, value]); runs.set(name, value); },
        deleteRun(name) { calls.push(["delete", name]); runs.delete(name); },
        deleteApproved(name) { calls.push(["delete-approved", name]); approved = null; }
    };
}

function controller(registry, settings = []) {
    return createLoginItemController({
        platform: "win32",
        registry,
        app: {
            setLoginItemSettings(value) {
                settings.push(value);
                if (value.openAtLogin) registry.writeRun(value.name, value.path);
            },
            getPath: () => exe
        }
    });
}

test("Windows login registration quotes paths with spaces and reads the value back", async () => {
    const registry = memoryRegistry();
    const settings = [];
    const login = controller(registry, settings);
    const enabled = await login.set(true);
    assert.equal(enabled.willLaunch, true);
    assert.equal(registry.readRun(LOGIN_ITEM_NAME), `"${exe}"`);
    assert.deepEqual(settings[0].args, []);
    assert.equal(settings[0].path, exe);
    await login.set(false);
    assert.equal(registry.readRun(LOGIN_ITEM_NAME), "");
    assert.equal((await login.set(true)).willLaunch, true);
    assert.equal((await login.get()).willLaunch, true);
});

test("a system-disabled or stale login item is reported off and is not rewritten by a read", async () => {
    const disabled = memoryRegistry({ runs: { [LOGIN_ITEM_NAME]: `"${exe}"` }, approved: Buffer.from([0x03, 0, 0, 0]) });
    const login = controller(disabled);
    const state = await login.get();
    assert.equal(state.willLaunch, false);
    assert.equal(state.systemDisabled, true);
    assert.deepEqual(disabled.calls, []);
    const stale = memoryRegistry({ runs: { [LOGIN_ITEM_NAME]: "\"D:\\Old Version\\Clash for Windows.exe\"" } });
    const staleLogin = controller(stale);
    assert.equal((await staleLogin.get()).stale, true);
    assert.equal((await staleLogin.get()).willLaunch, false);
    assert.deepEqual(stale.calls, []);
    assert.equal((await login.set(true)).willLaunch, true);
    assert.ok(disabled.calls.some(call => call[0] === "delete-approved"));
});

test("the startup switch follows Windows and does not re-enable a disabled login item from cache", async () => {
    const writes = [], launches = [];
    const workflow = createGeneralPageWorkflow({
        cache: { get: () => true, put: (...args) => writes.push(args) },
        keys: { AUTO_LAUNCH: "auto" },
        getLanguage: () => createTranslator(1),
        utilities: { showMessageBox: async () => {} }
    });
    const page = {
        ...workflow.data(),
        async $getAutoLaunch() { return { willLaunch: false, systemDisabled: true, stale: false, openAtLogin: true }; },
        $setAutoLaunch: async enabled => { launches.push(enabled); }
    };
    assert.equal(page.autoLaunch, false);
    await workflow.methods.setupSwitches.call(page);
    assert.equal(page.autoLaunch, false);
    assert.equal(page.autoLaunchLoading, false);
    assert.deepEqual(writes, [["auto", false]]);
    assert.deepEqual(launches, []);
});
