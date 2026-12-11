# Lynn v0.87.7

## 国内镜像站下载（推荐）

- [Windows x64](https://download.merkyorlynn.com/downloads/Lynn-0.87.7-Windows-Setup.exe)
- [macOS Apple Silicon](https://download.merkyorlynn.com/downloads/Lynn-0.87.7-macOS-arm64.dmg)
- [macOS Intel](https://download.merkyorlynn.com/downloads/Lynn-0.87.7-macOS-x64.dmg)
- [Linux x64 Debian](https://download.merkyorlynn.com/downloads/lynn_0.87.7_amd64.deb)
- [Linux x64 AppImage](https://download.merkyorlynn.com/downloads/Lynn-0.87.7.AppImage)

```bash
npm install -g --force "https://download.merkyorlynn.com/downloads/cli/lynn-cli-0.87.7.tgz"
```

## 更新内容

- 修复英文界面下「设置 → 模型服务」仍显示中文或翻译键的问题，覆盖模型超时设置、默认模型和服务商名称。语言切换会同步到主窗口和设置窗口，并保存选择。感谢 @souhaiebtar 的反馈和补丁。 [#80](https://github.com/MerkyorLynn/Lynn/issues/80) · [#81](https://github.com/MerkyorLynn/Lynn/pull/81)
- 新增 Linux x64 Debian 和 AppImage 安装包，内置 llama.cpp CPU 运行时。 [#82](https://github.com/MerkyorLynn/Lynn/pull/82)
- 调整模型区字阶、等宽模型 ID、中文字体回退与行高，优化树影在窄屏和高对比度下的显示。
- 实时赛事问答先核验赛事和时间范围。核验赛程为空时会说明没有比赛可预测。

## What changed

- Fixed untranslated labels in Settings → Providers, including request timeouts, the default model, and provider names. The selected language applies to both windows and is saved.
- Added Linux x64 Debian and AppImage packages with the bundled llama.cpp CPU runtime.
- Refined model typography and the leaf overlay for narrow windows and high-contrast settings.
- Sports answers verify the competition and time window before reporting scores or making predictions.
