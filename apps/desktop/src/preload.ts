import { contextBridge, ipcRenderer } from "electron";
import type { DesktopBridge } from "@t3-clone/shared";

/**
 * Preload 脚本运行在隔离的上下文中。
 * 我们只把明确的、受控的方法暴露到 window.desktopBridge，
 * 绝不直接把 ipcRenderer 或 Node API 整包暴露给网页。
 */
const bridge: DesktopBridge = {
  platform: process.platform,
  selectDirectory: () => ipcRenderer.invoke("dialog:selectDirectory"),
};

contextBridge.exposeInMainWorld("desktopBridge", bridge);
