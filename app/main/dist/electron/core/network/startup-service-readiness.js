"use strict";

// One recovery window for the helper, the controller, and the initial profile.
// Manual startup and Windows login share this path; it is not a second autostart pipeline.
const STARTUP_RECOVERY_BUDGET_MS = 45000;
const CORE_CONTROLLER_BUDGET_MS = 30000;
const CORE_CONTROLLER_PROBE_MS = 500;
const TRANSIENT_SERVICE = new Set(["Unknown", "Inactive"]);

function isServiceReady(status, activeStatus) {
    return status === activeStatus || status === "Active";
}

function startupFailureKey(stage) {
    if (stage === "service-auth") return "startupServiceAuth";
    if (stage === "service-update") return "startupServiceUpdate";
    return "startupServiceUnresponsive";
}

// Installed-but-silent helpers are retried until the deadline. Authentication
// and helper-update failures are terminal so a local core cannot hide them.
async function resolveStartupMode({
    statusService,
    activeStatus,
    tunRequested = false,
    sleep,
    now = Date.now,
    deadline
}) {
    const readStatus = async () => {
        try { return await statusService(); }
        catch (_error) { return "Unknown"; }
    };
    let status = await readStatus();
    while (TRANSIENT_SERVICE.has(status) && now() < deadline) {
        const pause = Math.min(CORE_CONTROLLER_PROBE_MS, deadline - now());
        if (!(pause > 0)) break;
        await sleep(pause);
        status = await readStatus();
    }
    if (isServiceReady(status, activeStatus)) return { mode: "service", status, stage: "service-ready" };
    if (status === "AuthFailed" || status === "UpdateRequired") {
        const stage = status === "AuthFailed" ? "service-auth" : "service-update";
        if (tunRequested) return { mode: "blocked", status, stage };
        return { mode: "local", status, stage };
    }
    if (tunRequested && TRANSIENT_SERVICE.has(status)) {
        return { mode: "blocked", status, stage: "service-unresponsive" };
    }
    return { mode: "local", status, stage: "service-unavailable" };
}

module.exports = {
    STARTUP_RECOVERY_BUDGET_MS,
    CORE_CONTROLLER_BUDGET_MS,
    CORE_CONTROLLER_PROBE_MS,
    resolveStartupMode,
    startupFailureKey
};
