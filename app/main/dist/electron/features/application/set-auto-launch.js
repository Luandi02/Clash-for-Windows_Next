"use strict";

function createAutoLaunch({ ipcRenderer }) {
    return enabled => ipcRenderer.invoke("app", "setLoginItemSettings", { openAtLogin: enabled });
}

function createAutoLaunchQuery({ ipcRenderer }) {
    return () => ipcRenderer.invoke("app", "getLoginItemSettings");
}

module.exports = { createAutoLaunch, createAutoLaunchQuery };
