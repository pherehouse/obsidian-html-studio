<div align="center">

# HTML Studio

**在 Obsidian 中直接阅读、查看和可视化编辑 HTML 文件。**

[![License: MIT](https://img.shields.io/badge/License-MIT-4C1.svg)](./LICENSE)
[![Made for Obsidian](https://img.shields.io/badge/Made%20for-Obsidian-7C3AED.svg)](https://obsidian.md)
[![GitHub release](https://img.shields.io/github/v/release/pherehouse/obsidian-html-studio?color=blue)](../../releases)

[![English](https://img.shields.io/badge/README-English-2b5797?style=flat-square)](./README.md)
[![简体中文](https://img.shields.io/badge/README-简体中文-c74634?style=flat-square)](./README.zh-CN.md)

</div>

## Installation and usage

HTML Studio opens HTML files inside Obsidian and supports page search, zoom, visual editing, and in-page back/forward navigation. New installations default to **Unrestricted mode** for scripted tabs and prototypes. Open only trusted HTML; existing saved modes are preserved.

1. Open **Settings → Community plugins → Browse**, search for **HTML Studio**, install and enable it.
2. Open an `.html` or `.htm` file from your vault. Use the view menu for search, zoom, editing, saving, and opening in your browser.
3. For manual installation, download `main.js`, `manifest.json`, and `styles.css` from the [latest release](../../releases/latest). Copy them to `<vault>/.obsidian/plugins/html-studio/`, then reload Obsidian and enable the plugin. Preserve your existing `data.json` when updating.

See the [English guide](./README.md) for full instructions. 以下为中文说明。


现在 AI 生成的 HTML 越来越好看了——PPT、报告、仪表盘。但开会前想改个标题，还得回去翻代码。

HTML Studio 让你**直接点上去改**。改完保存，就这么简单。

<div align="center">

![HTML Studio 演示 —— 在 Obsidian 中可视化编辑](./assets/demo.gif)

</div>

---

## 它有什么不同

- **像改文档一样改网页** —— 点文字直接输入，点图片直接替换。幻灯片和长页面都支持，不管文件怎么写的。
- **保存不会弄坏文件** —— 只合并你改过的部分，脚本和样式原样保留。
- **默认支持交互** —— 新安装默认使用 Unrestricted 模式，允许网页脚本运行，页签和原型可直接交互。请仅打开可信 HTML；仍可在设置中选择受限模式。

## 功能特性

### 📖 阅读与浏览

在 Obsidian 中直接打开 `.html` / `.htm` / `.mhtml` 文件 —— 渲染呈现，而非原始源码。

- **iframe 渲染** —— 默认 Unrestricted 模式允许网页脚本运行，不提供安全沙箱隔离；提供 5 种运行模式可选（Balance / Low Restricted / Unrestricted / High Restricted / Text-only）。
- **适配各种结构** —— 幻灯片（reveal.js、JMC 书页式分页 HTML……）与纵向滚动长页（报告、简报、仪表盘）均可自动识别并正确渲染。
- **缩放（放大/缩小/重置）**、自定义背景色、**页内搜索**。
- **支持 MHTML** —— 可打开浏览器保存的 `.mht` / `.mhtml` 网页存档。
- **在默认浏览器中打开** —— 一个菜单动作，把文件交给系统浏览器做全保真预览。
- **对上游的 Bug 修复：** `position: fixed` 元素正确悬浮（上游无条件写入 `transform: scale(1)` 会破坏 fixed 定位）。

### ✏️ 可视化编辑

- **点击编辑文字** —— 文件中的所有文本块均可就地编辑：标题、段落、列表项、表格单元格，以及 `div` / `span` 内的文字。通过文本节点遍历器自动标记所有可编辑区域，不受页面标签习惯限制。
- **替换图片** —— 点击任意图片并选择本地文件；图片以 Data URL 内嵌，保存后的文件完全自包含、离线可用。
- **幻灯片式翻页编辑** —— 幻灯片配备悬浮页码条 + `← →` 键盘翻页（7 种选择器策略自动探测，配合真分页启发式判定，纵向长页不会被误判为幻灯片、保持原生滚动）。
- **动态目录导航可编辑**（v2.0.1）—— JS 运行时生成的悬浮目录（由各 slide 的 `data-title` 构建）同样可编辑：点击目录文字直接修改，保存时写回对应 slide。运行时生成的 UI 绝不会写进你的文件。
- **安全保存（母版合并）** —— 保存时重新从磁盘读取原文件作为母版，仅替换编辑过的部分。脚本、样式及其他未编辑内容原样保留——即使预览模式曾剥离它们。

### 🛡 链接安全处理

- 普通点击外部链接不跳转——同时防止误触跟踪/埋点上报。使用 `⌘/Ctrl + 点击` 刻意打开，或在页面菜单中随时开关拦截。

## 使用方法

1. 在仓库中打开任意 `.html` / `.htm` 文件 —— 将以 HTML Studio 视图打开，而非原始文本。
2. **编辑**：打开右上角 `⋮` 菜单 → **编辑此页面**。文字变为可编辑（蓝色聚焦框）；点击图片可替换。幻灯片用 `← →` 或悬浮页码条翻页。
3. **保存**：`⋮` 菜单 → **保存修改**。原文件以母版合并方式重写，运行时脚本保持原样。
4. **链接**：默认拦截；`⌘/Ctrl + 点击` 手动打开，或在 `⋮` 菜单中切换。
5. **浏览器**：`⋮` 菜单 → **在默认浏览器中打开**。

> 新安装默认使用 **Unrestricted** 模式，支持网页交互。预览顶部会提示脚本是否启用，请仅打开可信 HTML。升级会保留已保存的模式；如果按钮或页签无反应，可在 HTML Studio 设置中切换为 Unrestricted，并重新打开文件。更新或重装时请保留 `data.json`，以保留原设置。

## 安装

### 社区插件市场（最简单）

`设置 → 第三方插件 → 社区插件市场`，搜索 **HTML Studio**，点击安装并启用。

<div align="center">

![Obsidian 社区插件市场中的 HTML Studio](./assets/community-plugin.png)

</div>

### 从 GitHub 手动安装

1. 从 [最新 Release](../../releases/latest) 分别下载 `main.js`、`manifest.json` 和 `styles.css`。
2. 在仓库的 `.obsidian/plugins/html-studio/` 目录中放入这三个文件。
3. 重新加载 Obsidian，在第三方插件中启用 HTML Studio。更新时保留原有 `data.json` 设置文件。

### BRAT（推荐用于跟踪更新）

将本仓库添加到 [BRAT](https://github.com/TfTHacker/obsidian42-brat)，它会自动跟踪 release 更新。

## 兼容性说明

- 编辑与保存仅限桌面端（使用 Electron 原生对话框 API）。
- 在你显式保存之前，文件绝不会被修改。查看器本身是只读的。

## 致谢与许可

- **本项目**由 [pherehouse](https://github.com/pherehouse) 开发维护。
- **基于** **Nuthrash** 的 [obsidian-html-plugin](https://github.com/nuthrash/obsidian-html-plugin) —— 感谢其扎实的查看器基础、多模式渲染管线和 MHTML 支持。本 Fork 的新增内容：可视化编辑、智能幻灯片识别、母版合并保存、链接拦截、默认浏览器移交，以及 `position:fixed` 修复。
- 感谢 Obsidian 社区的反馈与灵感。

以 [MIT License](LICENSE) 开源，并遵循上游许可协议。
