#!/usr/bin/env node
/**
 * download-git-portable.ts — CI 用，下载 MinGit 到 vendor/git-portable/
 *
 * Windows 打包前运行：node --import tsx scripts/download-git-portable.ts
 * electron-builder 的 extraResources 会把 vendor/git-portable/ 打进安装包的 resources/git/
 */

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const VENDOR_DIR = path.join(ROOT, "vendor", "git-portable");

// MinGit-busybox 版本和下载 URL（包含 Git 和 BusyBox，可独立运行）
const MINGIT_VERSION = "2.47.1";
const MINGIT_URL = `https://github.com/git-for-windows/git/releases/download/v${MINGIT_VERSION}.windows.1/MinGit-${MINGIT_VERSION}-busybox-64-bit.zip`;
const ZIP_PATH = path.join(ROOT, "vendor", `mingit-${MINGIT_VERSION}.zip`);
const gitExecutable = path.join(VENDOR_DIR, "cmd", "git.exe");
const busyboxExecutable = path.join(VENDOR_DIR, "mingw64", "bin", "busybox.exe");

async function main(): Promise<void> {
  // 已存在则跳过
  if (fs.existsSync(gitExecutable) && fs.existsSync(busyboxExecutable)) {
    console.log(`[download-git-portable] MinGit ${MINGIT_VERSION} already present, skipping.`);
    return;
  }

  fs.mkdirSync(path.join(ROOT, "vendor"), { recursive: true });

  // 下载
  console.log(`[download-git-portable] Downloading MinGit ${MINGIT_VERSION}...`);
  execFileSync("curl", ["--fail", "--location", "--output", ZIP_PATH, MINGIT_URL], { stdio: "inherit" });

  // 解压
  console.log("[download-git-portable] Extracting...");
  fs.mkdirSync(VENDOR_DIR, { recursive: true });

  if (process.platform === "win32") {
    const systemTar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
    execFileSync(systemTar, ["-xf", ZIP_PATH, "-C", VENDOR_DIR], { stdio: "inherit", windowsHide: true });
  } else {
    execFileSync("unzip", ["-o", "-q", ZIP_PATH, "-d", VENDOR_DIR], { stdio: "inherit" });
  }

  // 清理 zip
  fs.unlinkSync(ZIP_PATH);

  if (!fs.existsSync(gitExecutable) || !fs.existsSync(busyboxExecutable)) {
    throw new Error("MinGit archive did not provide cmd/git.exe and mingw64/bin/busybox.exe");
  }
  console.log(`[download-git-portable] MinGit ${MINGIT_VERSION} ready at ${VENDOR_DIR}`);
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error("[download-git-portable] Failed:", message);
  process.exit(1);
});
