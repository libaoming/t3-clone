import type { DesktopBridge } from "@t3-clone/shared";

declare global {
  interface Window {
    desktopBridge?: DesktopBridge;
  }
}

export {};
