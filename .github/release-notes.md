# Lynn v0.87.8

## 国内镜像站下载（推荐）

- [Windows x64](https://download.merkyorlynn.com/downloads/Lynn-0.87.8-Windows-Setup.exe)
- [macOS Apple Silicon](https://download.merkyorlynn.com/downloads/Lynn-0.87.8-macOS-arm64.dmg)
- [macOS Intel](https://download.merkyorlynn.com/downloads/Lynn-0.87.8-macOS-x64.dmg)
- [Linux x64 Debian](https://download.merkyorlynn.com/downloads/lynn_0.87.8_amd64.deb)
- [Linux x64 AppImage](https://download.merkyorlynn.com/downloads/Lynn-0.87.8.AppImage)

```bash
npm install -g --force "https://download.merkyorlynn.com/downloads/cli/lynn-cli-0.87.8.tgz"
```

## 更新内容

- GUI 和 CLI 加入 Live Compact。大段文件、终端和 MCP 输出可先看预览，再按行、列或关键词取回原文。
- 本地小切保留近期工具结果。Penro Loop 结合上下文余量、缓存和复用成本，邀请模型折叠已经完成的阶段。可在归档目录回查证据。
- 点击输入框旁的上下文用量或在 CLI 输入 `/live-compact` 查看统计、选择预设或冻结新的压缩。冻结期间仍可查阅已有归档。
- 支持长任务恢复，保护不完整的工具调用和签名推理记录。更新桌面与 CLI 依赖。

## What changed

- Live Compact previews large file, shell and MCP results. Retrieve original evidence by line, column or keyword.
- Local cuts keep recent tool rounds. Penro Loop weighs available space, cache and reuse costs before asking the model to fold completed stages.
- Inspect activity, change presets or freeze new changes from the context meter or `/live-compact`. Archived evidence stays readable while frozen.
- Preserve incomplete tool calls and signed reasoning across long tasks. Update desktop and CLI dependencies.
