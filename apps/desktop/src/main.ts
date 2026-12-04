import { existsSync } from "node:fs";
import path from "node:path";
import { app, BrowserWindow, dialog, ipcMain } from "electron";

const WEB_URL = process.env.T3_CLONE_WEB_URL ?? "http://127.0.0.1:5173";

function createMainWindow(): BrowserWindow {
  // 使用 app.getAppPath() 而不是 __dirname，避免打包工具把 __dirname 内联成源码路径
  const preloadPath = path.join(app.getAppPath(), "dist", "preload.cjs");
  if (!existsSync(preloadPath)) {
    console.error(`[desktop] Preload script missing: ${preloadPath}`);
  }

  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    title: "T3 Clone",
    backgroundColor: "#09090b",
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    webPreferences: {
      preload: preloadPath,
      // 安全三件套：关闭 Node 集成 + 开启上下文隔离 + 开启沙箱
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });

  win.once("ready-to-show", () => {
    win.show();
    if (process.platform === "darwin") {
      app.focus({ steal: true });
    }
  });

  void win.loadURL(WEB_URL);
  return win;
}

/**
 * 主进程注册 IPC 处理器：
 * 渲染进程只能通过 preload 触发这个具名通道，不能自行执行任意系统调用。
 */
ipcMain.handle("dialog:selectDirectory", async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const options: Electron.OpenDialogOptions = {
    title: "选择本地项目目录",
    properties: ["openDirectory"],
  };

  const result = win
    ? await dialog.showOpenDialog(win, options)
    : await dialog.showOpenDialog(options);

  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }
  return result.filePaths[0];
});

app.whenReady().then(() => {
  createMainWindow();

  // macOS 习惯：点击 Dock 图标时如果没窗口则重新打开一个
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
