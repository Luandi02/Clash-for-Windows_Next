"use strict";

const {
    CORE_CONTROLLER_BUDGET_MS,
    CORE_CONTROLLER_PROBE_MS,
    STARTUP_RECOVERY_BUDGET_MS
} = require("../../core/network/startup-service-readiness");

function createClashCoreRuntime({
    childProcess,
    fs,
    path,
    serviceApi,
    getSensitiveValues = () => [],
    logger = console,
    sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)),
    now = Date.now
}) {
    function killProcess(processHandle, platform = process.platform) {
        const pid = processHandle && processHandle.pid;
        if (!pid) return;
        try {
            if (!Number.isSafeInteger(pid) || pid <= 0) return;
            if (platform === "win32") childProcess.execFileSync("taskkill", ["/F", "/PID", String(pid)], { windowsHide: true });
            else processHandle.kill("SIGKILL");
        } catch (_error) {}
    }

    async function stop({ processHandle, lightweightMode, platform }) {
        killProcess(processHandle, platform);
        if (!lightweightMode) {
            await serviceApi.stop().catch(() => {});
        }
    }

    async function getStatus(clashApi, timeout = 1000) {
        try {
            const response = await clashApi.getConfig({
                validateStatus: () => true,
                timeout
            });
            const hasMixedPort = response.data
                && Object.prototype.hasOwnProperty.call(response.data, "mixed-port");
            return {
                connected: response.status === 200,
                mixedPort: hasMixedPort ? response.data["mixed-port"] : -1
            };
        } catch (_error) {
            return { connected: false, mixedPort: -1 };
        }
    }

    async function start({
        clashPath,
        binaryPath,
        coreType,
        logLevel,
        isLocalMode,
        portableMode,
        devMode,
        lightweightMode,
        clashApi,
        startupErrorMessage,
        onLogFile,
        onCoreReady,
        onServiceFallback,
        allowLocalFallback = true,
        coreReadyBudgetMs,
        readyBudgetMs
    }) {
        logger.info("restarting clash core...");
        const logPath = path.join(clashPath, "logs", createLogName());
        removeExpiredLogs(path.join(clashPath, "logs"));

        if (lightweightMode && (await getStatus(clashApi)).connected) {
            return { processHandle: null, skipped: true };
        }

        async function waitForController(deadline) {
            while (now() < deadline) {
                if ((await getStatus(clashApi, 150)).connected) return true;
                const pause = Math.min(CORE_CONTROLLER_PROBE_MS, deadline - now());
                if (!(pause > 0)) break;
                await sleep(pause);
            }
            return false;
        }

        if (!isLocalMode) {
            let response = null;
            let startRequestFailed = false;
            try {
                response = await serviceApi.start({
                    path: devMode ? path.join(process.cwd(), binaryPath) : binaryPath,
                    cwd: clashPath,
                    silent: logLevel === "silent",
                    redactValues: getSensitiveValues().filter(value => typeof value === "string" && value.length > 0)
                });
            } catch (_error) {
                // Process creation can outlive the HTTP request (for example
                // while Windows scans a newly installed binary). Check the Core
                // API before falling back and starting a duplicate local core.
                startRequestFailed = true;
            }
            if (response && (response.status === 401 || response.status === 403)) {
                return { processHandle: null, fallback: false, failure: "auth-failed", serviceMode: false };
            }
            const accepted = startRequestFailed || response?.status === 200;
            if (accepted) {
                if (response && response.data) onLogFile(response.data);
                const requested = Number.isFinite(coreReadyBudgetMs) ? coreReadyBudgetMs : readyBudgetMs;
                const budget = Math.min(STARTUP_RECOVERY_BUDGET_MS, Math.max(0, Number.isFinite(requested) ? requested : CORE_CONTROLLER_BUDGET_MS));
                // A helper can acknowledge /start even when the selected core
                // reads the wrong home or exits immediately. Require its API to
                // become reachable before reporting Service Mode as successful.
                if (await waitForController(now() + budget)) {
                    await onCoreReady();
                    return { processHandle: null, serviceMode: true };
                }
            }
            if (allowLocalFallback === false) {
                // TUN needs the privileged helper. A second local core can accept
                // the profile without creating a tunnel, so stop and report instead.
                await serviceApi.stop().catch(() => {});
                return {
                    processHandle: null, fallback: false, serviceMode: false,
                    failure: accepted ? "core-not-ready" : "helper-refused"
                };
            }
            logger.info("fail to spawn in service mode, fallback to local mode");
            await serviceApi.stop().catch(() => {});
            await onServiceFallback();
            return { processHandle: null, fallback: true, failure: "local-fallback", serviceMode: false };
        }

        // Always pass the data directory. In Service Mode the process runs as a
        // system account, whose default ~/.config/clash is not the user's CFW data.
        const args = ["-d", clashPath];
        const processHandle = childProcess.spawn(binaryPath, args, {
            cwd: path.dirname(binaryPath),
            windowsHide: true,
            shell: false,
            detached: false,
            stdio: ["ignore", "pipe", "pipe"]
        });
        let readyNotified = false;
        const handleOutput = async output => {
            const text = output.toString();
            if (!readyNotified && /\[API\].*listening addr=|RESTful API listening at:/i.test(text)) {
                readyNotified = true;
                logger.info("clash core startup success!");
                await onCoreReady();
            }
            if (/ERR|level=error/i.test(text)) logger.error(startupErrorMessage);
        };
        processHandle.stdout.on("data", handleOutput);
        processHandle.stderr.on("data", handleOutput);
        processHandle.on("exit", () => {});
        processHandle.on("error", () => logger.error(startupErrorMessage));

        if (logLevel !== "silent") {
            const stream = fs.createWriteStream(logPath, { flags: "a" });
            processHandle.stdout.pipe(stream);
            processHandle.stderr.pipe(stream);
            onLogFile(logPath);
        }
        return { processHandle, serviceMode: false };
    }

    function removeExpiredLogs(logDirectory) {
        fs.readdir(logDirectory, (error, files) => {
            if (error || !files) return;
            for (const file of files) {
                // Service helpers append a unique suffix to avoid log collisions.
                const match = file.match(/^(\d{4}-\d{2}-\d{2}-\d{6})(?:-[a-fA-F0-9-]{1,64})?\.log$/);
                if (!match) continue;
                const timestamp = parseLogTimestamp(match[1]);
                if (timestamp && Date.now() - timestamp > 7 * 24 * 60 * 60 * 1000) {
                    fs.unlink(path.join(logDirectory, file), () => {});
                }
            }
        });
    }

    function createLogName(now = new Date()) {
        const pad = value => String(value).padStart(2, "0");
        return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-`
            + `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.log`;
    }

    function parseLogTimestamp(value) {
        const match = value.match(/^(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})(\d{2})$/);
        if (!match) return 0;
        return new Date(
            Number(match[1]), Number(match[2]) - 1, Number(match[3]),
            Number(match[4]), Number(match[5]), Number(match[6])
        ).getTime();
    }

    return { killProcess, stop, getStatus, start };
}

module.exports = { createClashCoreRuntime };
