"use strict";

const { execFileSync } = require("node:child_process");

const LOGIN_ITEM_NAME = "com.lbyczf.clashwin";
const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const APPROVED_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run";

function assertExecutable(exe) {
    if (typeof exe !== "string" || exe.length === 0 || exe.length > 32767 || /["\r\n\0]/.test(exe)) {
        throw new Error("Invalid startup executable");
    }
}

function quotedCommand(exe) {
    return `"${exe}"`;
}

function commandMatchesExecutable(command, exe) {
    const trimmed = String(command || "").trim();
    if (!trimmed || !exe) return { matches: false, quoted: false };
    const quoted = quotedCommand(exe).toLowerCase();
    const folded = trimmed.toLowerCase();
    if (folded === quoted || folded.startsWith(`${quoted} `)) return { matches: true, quoted: true };
    const plain = exe.toLowerCase();
    if (folded === plain || folded.startsWith(`${plain} `)) return { matches: true, quoted: false };
    return { matches: false, quoted: false };
}

function startupApprovedEnabled(value) {
    if (value == null || value === "") return true;
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(String(value).replace(/\s+/g, ""), "hex");
    if (bytes.length === 0) return true;
    // Windows stores a disabled StartupApproved item with an odd first byte.
    return (bytes[0] & 1) === 0;
}

function inspectWindowsLoginItem({ registry, exe, name = LOGIN_ITEM_NAME }) {
    const runValue = registry.readRun(name) || "";
    const approved = startupApprovedEnabled(registry.readApproved(name));
    const match = commandMatchesExecutable(runValue, exe);
    const registered = match.matches;
    const quotedOk = registered && (!/\s/.test(exe) || match.quoted);
    return {
        willLaunch: quotedOk && approved,
        openAtLogin: registered,
        systemDisabled: registered && !approved,
        stale: Boolean(runValue) && !registered,
        path: exe
    };
}

function applyWindowsLoginItem({ app, registry, enabled, exe, name = LOGIN_ITEM_NAME }) {
    assertExecutable(exe);
    if (enabled) {
        app.setLoginItemSettings({ openAtLogin: true, path: exe, args: [], name });
        const match = commandMatchesExecutable(registry.readRun(name), exe);
        // Electron 44.7.2 can persist an unquoted path. Windows would then
        // execute only the first token when the install directory has spaces.
        if (!match.matches || (/\s/.test(exe) && !match.quoted)) registry.writeRun(name, quotedCommand(exe));
        // Clearing StartupApproved is an explicit user enable, never a startup sync.
        if (!startupApprovedEnabled(registry.readApproved(name))) registry.deleteApproved(name);
    } else {
        app.setLoginItemSettings({ openAtLogin: false, path: exe, args: [], name });
        registry.deleteRun(name);
    }
    const state = inspectWindowsLoginItem({ registry, exe, name });
    if (state.willLaunch !== enabled) {
        const error = new Error("Login item was not applied");
        error.loginItem = state;
        throw error;
    }
    return state;
}

function parseRegQuery(output, kind) {
    for (const line of String(output || "").split(/\r?\n/)) {
        if (kind === "sz") {
            const match = line.match(/REG_(?:EXPAND_)?SZ\s+(.*)$/);
            if (match) return match[1];
        } else {
            const match = line.match(/REG_BINARY\s+([0-9A-Fa-f\s]+)$/);
            if (match && /[0-9A-Fa-f]/.test(match[1])) return Buffer.from(match[1].replace(/\s+/g, ""), "hex");
        }
    }
    return kind === "sz" ? "" : null;
}

function createWindowsLoginRegistry({ command = execFileSync } = {}) {
    const query = (key, name, kind) => {
        try {
            return parseRegQuery(command("reg", ["query", key, "/v", name], { encoding: "utf8", windowsHide: true }), kind);
        } catch (_error) {
            return kind === "sz" ? "" : null;
        }
    };
    const run = (args) => command("reg", args, { windowsHide: true, stdio: "ignore" });
    return {
        readRun: name => query(RUN_KEY, name, "sz"),
        readApproved: name => query(APPROVED_KEY, name, "binary"),
        writeRun(name, value) { run(["add", RUN_KEY, "/v", name, "/t", "REG_SZ", "/d", value, "/f"]); },
        deleteRun(name) { try { run(["delete", RUN_KEY, "/v", name, "/f"]); } catch (_error) {} },
        deleteApproved(name) { try { run(["delete", APPROVED_KEY, "/v", name, "/f"]); } catch (_error) {} }
    };
}

module.exports = {
    LOGIN_ITEM_NAME,
    commandMatchesExecutable,
    startupApprovedEnabled,
    inspectWindowsLoginItem,
    applyWindowsLoginItem,
    createWindowsLoginRegistry
};
