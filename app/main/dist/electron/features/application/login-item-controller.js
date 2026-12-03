"use strict";

const { writeAtomic } = require("../../core/storage/atomic-file");
const {
    applyWindowsLoginItem,
    createWindowsLoginRegistry,
    inspectWindowsLoginItem
} = require("./windows-login-item");

function createLoginItemController({ platform, app, fs, path, registry }) {
    const windowsRegistry = () => registry || createWindowsLoginRegistry();
    async function set(enabled) {
        if (platform === "linux") {
            const version = app.getVersion();
            const executable = app.getPath("exe");
            const home = app.getPath("home");
            if (/[\x00-\x1f]/.test(executable) || /[\r\n]/.test(version)) throw new Error("Invalid autostart metadata");
            const escapedExecutable = Array.from(executable, character => character === "%" ? "%%" : ["\\", '"', "`", "$"].includes(character) ? `\\${character}` : character).join("");
            const directory = path.join(home, ".config", "autostart");
            const file = path.join(directory, "cfw.desktop");
            const content = `[Desktop Entry]\nType=Application\nVersion=${version}\nName=Clash for Windows\nComment=Clash for Windows startup script\nExec="${escapedExecutable}"\nStartupNotify=false\nTerminal=false\n`;
            if (enabled) {
                fs.mkdirSync(directory, { recursive: true });
                writeAtomic({ fs, path, file, content });
            } else if (fs.existsSync(file)) fs.unlinkSync(file);
            return { willLaunch: enabled === true, openAtLogin: enabled === true, systemDisabled: false, stale: false };
        }
        if (platform !== "win32") {
            app.setLoginItemSettings({ openAtLogin: enabled });
            if (typeof app.getLoginItemSettings !== "function") {
                return { willLaunch: enabled === true, openAtLogin: enabled === true, systemDisabled: false, stale: false };
            }
            const settings = app.getLoginItemSettings();
            const systemDisabled = settings?.status === "requires-approval";
            const willLaunch = settings?.openAtLogin === true && settings.enabled !== false && !systemDisabled && settings.status !== "not-found";
            if (willLaunch !== enabled) {
                const error = new Error("Login item was not applied");
                error.loginItem = { willLaunch, openAtLogin: settings?.openAtLogin === true, systemDisabled, stale: settings?.status === "not-found" };
                throw error;
            }
            return { willLaunch, openAtLogin: settings.openAtLogin === true, systemDisabled, stale: false };
        }
        return applyWindowsLoginItem({ app, registry: windowsRegistry(), enabled, exe: app.getPath("exe") });
    }
    function get() {
        if (platform === "win32") return inspectWindowsLoginItem({ registry: windowsRegistry(), exe: app.getPath("exe") });
        if (typeof app.getLoginItemSettings !== "function") {
            return { willLaunch: false, openAtLogin: false, systemDisabled: false, stale: false };
        }
        const settings = app.getLoginItemSettings();
        const open = settings?.openAtLogin === true;
        const systemDisabled = settings?.status === "requires-approval";
        return {
            willLaunch: open && settings.enabled !== false && !systemDisabled && settings.status !== "not-found",
            openAtLogin: open,
            systemDisabled,
            stale: settings?.status === "not-found"
        };
    }
    return { set, get };
}

function createLoginItemRuntime(dependencies) {
    return createLoginItemController(dependencies).set;
}

module.exports = { createLoginItemController, createLoginItemRuntime };
