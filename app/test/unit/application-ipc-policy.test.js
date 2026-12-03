"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { registerApplicationIpc } = require("../../main/dist/electron/features/application/register-application-ipc");
const { LOGIN_ITEM_NAME } = require("../../main/dist/electron/features/application/windows-login-item");

test("application IPC rejects subframes and strips executable overrides from login settings", async () => {
    const handlers = {};
    const mainFrame = {};
    const webContents = { mainFrame };
    const settings = [];
    const runs = new Map();
    const exe = "C:\\Program Files\\Clash for Windows\\Clash for Windows.exe";
    registerApplicationIpc({
        ipcMain: { handle(channel, callback) { handlers[channel] = callback; }, on(channel, callback) { handlers[channel] = callback; } },
        getMainWindow: () => ({ webContents }), platform: "win32",
        app: {
            setLoginItemSettings: value => settings.push(value),
            getPath: name => name === "exe" ? exe : "C:\\Users\\user",
            quit() { throw new Error("Unauthorized quit"); }
        },
        registry: {
            readRun: name => runs.get(name) || "",
            readApproved: () => null,
            writeRun: (name, value) => runs.set(name, value),
            deleteRun: name => runs.delete(name),
            deleteApproved() {}
        }
    });
    const event = { sender: webContents, senderFrame: mainFrame };
    assert.throws(() => handlers.app({ ...event, senderFrame: {} }, "getVersion"), /sender/);
    assert.throws(() => handlers["cleanup-done"]({ ...event, senderFrame: {} }), /sender/);
    assert.throws(() => handlers.app(event, "setLoginItemSettings", { openAtLogin: "true" }), /login/);
    const enabled = await handlers.app(event, "setLoginItemSettings", { openAtLogin: true, path: "untrusted.exe", args: ["untrusted"] });
    assert.equal(enabled.willLaunch, true);
    assert.deepEqual(settings, [{ openAtLogin: true, path: exe, args: [], name: LOGIN_ITEM_NAME }]);
    assert.equal(runs.get(LOGIN_ITEM_NAME), `"${exe}"`);
    assert.equal((await handlers.app(event, "getLoginItemSettings")).willLaunch, true);
    assert.throws(() => handlers.app(event, "exit", "0 & injected"), /code/);
});
