<div align="center">

<h1>Super-Offer</h1>

<p>面向求职者的桌面应用，用同一份档案填写网申、跟进投递、准备面试。</p>

<p>
  <img src="https://img.shields.io/badge/Tauri-2-167D85?logo=tauri&amp;logoColor=white" alt="Tauri 2">
  <img src="https://img.shields.io/badge/React-19-087EA4?logo=react&amp;logoColor=white" alt="React 19">
  <img src="https://img.shields.io/badge/Rust-B55029?logo=rust&amp;logoColor=white" alt="Rust">
  <img src="https://img.shields.io/badge/SQLite-546C81?logo=sqlite&amp;logoColor=white" alt="SQLite">
</p>

<p><strong><a href="README.md">简体中文</a></strong> · <a href="README_EN.md">English</a></p>

<p><a href="#预览">预览</a> · <a href="#功能特性">功能</a> · <a href="#快速开始">快速开始</a> · <a href="#按需连接服务">配置</a> · <a href="#项目结构">项目结构</a></p>

</div>

**档案和投递记录保存在本机。** 不配置 AI，也能填写网申、按简历自测和练习 120 道内置题。

## 预览

<p align="center">
  <a href="assets/readme-preview.gif"><img src="assets/readme-preview.gif" alt="一键填写网申、查看技术二面时间、展开项目自测答案" width="960"></a>
</p>

## 功能特性

- **个人档案**　为不同岗位保存多份档案，可从文字版 PDF 或 DOCX 简历中提取资料。
- **网申填写**　授权连接 Chrome 或 Edge，一键填表或只补空白，保留手动修改的内容。
- **投递跟踪**　用看板跟进每份申请，在日程里查看笔试和多轮面试安排。
- **面试练习**　按简历自测，在题库里做题、记笔记，也能结合岗位和项目源码模拟面试。
- **面试复盘**　导入录音并校对转写稿，或直接写下面试问答，再生成复盘报告。

## 快速开始

### 下载桌面版

| 系统 | 下载安装包 |
| --- | --- |
| Windows x64 | [Windows 安装程序](https://github.com/IT-coder-Yy/Super-Offer/releases/download/preview-0.1.1/super-offer-x86_64-pc-windows-msvc.setup.exe) |
| macOS | [Apple Silicon](https://github.com/IT-coder-Yy/Super-Offer/releases/download/preview-0.1.1/super-offer-aarch64-apple-darwin.dmg) · [Intel](https://github.com/IT-coder-Yy/Super-Offer/releases/download/preview-0.1.1/super-offer-x86_64-apple-darwin.dmg) |
| Linux x64 | [AppImage](https://github.com/IT-coder-Yy/Super-Offer/releases/download/preview-0.1.1/super-offer-x86_64-unknown-linux-gnu.AppImage) |

### 跟着动图试一次

1. 在 **个人档案** 手填资料或点「导入简历预填」，核对后点「保存进度」。缺项可以留空。
2. 在 **投递看板** 点「新增申请」，填写公司和岗位，关联刚保存的档案版本。
3. 用 Chrome 或 Edge 打开网申表。在 **浏览器填写** 点「连接现有浏览器」，确认授权，选好页面和档案。在悬浮窗点「一键填写」，只想补空白就点「补充填写」。
4. 核对字段、附件和授权选项，**由你在官网提交**。回到投递看板点「确认已提交」，记录实际提交时间。收到面试通知后再添加面试轮次。
5. 在 **题库与笔记** 的「按简历复习」中选择档案，先试着回答，再展开核对原文。

只想自测，可以在第 1 步填好项目、工作经历或自定义问答，直接跳到第 5 步。技术栈匹配到题目时，还可以点「连练相关题」。

## 按需连接服务

在 **AI 服务** 中填写服务名称、模型名称、完整接口地址和 API Key。聊天和转写可以选不同的服务商，不需要创建 `.env`。

| 想做什么 | 需要配置 |
| --- | --- |
| 练习面试、获取开放题建议、用文字稿复盘 | 聊天服务 |
| 转写录音、用语音回答问题 | 语音转写 |
| 从一段录音生成复盘报告 | 先转写，再用聊天服务复盘 |

**音频只发给转写服务。** 生成复盘时，聊天服务收到的是你选定的稿本文字、来源和覆盖情况。

<details>
<summary>接口地址、测试与费用</summary>

- **聊天服务** 支持兼容 OpenAI Chat Completions 的普通和流式接口。完整地址通常以 `/chat/completions` 结尾。
- **语音转写** 使用接收 `multipart` 音频文件的 `/audio/transcriptions` 接口。

请填写完整的 HTTPS 地址，本机服务也可以使用 HTTP。Key 保存在系统凭证库。保存后可点「发送测试」，测试和日常调用都可能收费。客户端不限制调用次数，可以查看用量或停止任务。服务商未返回的用量会标为未知。

</details>

<details>
<summary>简历和项目代码会发给模型吗？</summary>

新建文字面试时，可以从指定档案版本的配套简历提取文字。核对、删减并勾选同意后，才会把这段文字发给聊天服务。编辑文字或切换档案后需再次确认。浏览器中的开放题也需单独授权，启用后会发送当前问题和所选档案。

项目目录和 ZIP 只读导入。客户端不会运行其中的程序或脚本、安装依赖，也不会执行 README 里的指令。默认排除凭证、链接、依赖和构建产物。导入清单会列出排除项和失败原因。当前最多处理 20,000 个条目，单文件 2 MiB，总读取量 256 MiB，目录深度 64。Windows 读取期间可能暂时无法移动或删除相关目录。

本地检索不需要模型。向模型发送代码前，请检查并确认允许外发的范围，自动识别可能漏掉敏感内容。每次只发送该范围内的相关片段，授权可以撤回。引用保留材料版本、相对路径、行号和内容校验信息，修改原目录或清理完整副本不会改写已保存的证据。

</details>

<details>
<summary>题库分组、面试反馈与录音格式</summary>

题库有 408、前端与全栈、后端、AI Agent、算法与大模型、项目工程六个分组，每组 20 道题。

文字面试默认 6 个主问题，数量可调，每题最多追问 2 次。练习和模拟不会改变真实投递阶段。报告区分源码事实、用户说明和推测。代码本身不能证明个人贡献，报告也不预测录用概率。展开「原始模型报告」可查看解释、参考回答和薄弱点。可以根据引用材料在本地保存更正，原报告、历史回答和引用仍可回看，更正也会随备份恢复。

支持 MP3 Layer III、PCM16 WAV 和未加密的 AAC-LC M4A。文件最大 50 MiB，时长不超过 2 小时，服务商可能另有限制。部分转写失败时可以单独重试。纯文本转写可能混淆说话人，请特别核对术语、数字和否定词。校正后另存稿本，旧报告保留原引用。语音输入先到回答框，由你编辑后发送。

</details>

## 项目结构

```text
Super-Offer/
├── src/               # React + TypeScript
├── src-tauri/
│   ├── src/           # Rust 桌面逻辑
│   ├── migrations/    # SQLite 迁移
│   └── knowledge/     # 题库与许可
├── browser/           # 浏览器连接与填写
├── assets/            # 图标和动画
├── scripts/           # 资源准备与发布
├── tests/             # 界面与集成测试
└── .github/workflows/ # 构建与发布工作流
```

<details>
<summary>从源码运行和测试</summary>

开发环境使用 Node.js 24 和 Rust 1.100.1。按 [Tauri 系统要求](https://v2.tauri.app/start/prerequisites/) 准备工具链。Windows 使用 MSVC 和 WebView2。Linux 在 Ubuntu 上构建，除 WebKitGTK 4.1 外还需安装 `gstreamer1.0-plugins-good` 和 `ffmpeg`。FFmpeg 仅在构建时转换开场视频。

```sh
git clone https://github.com/IT-coder-Yy/Super-Offer.git
cd Super-Offer
npm ci --ignore-scripts
cargo fetch --manifest-path src-tauri/Cargo.toml --locked
npm run desktop
```

开发和构建会自动执行 `npm run assets`，准备图标、中文 PDF CMap、第三方许可和浏览器辅助程序。按目标架构下载 Node.js 24.14.1 和补充许可，核对 SHA-256 后缓存到 `.s0-work`。离线开发前先联网准备依赖并执行一次。安装包已包含辅助程序所需的 Node.js 和 Playwright Core，普通用户无需安装开发工具或 Python。浏览器需自行安装。

```sh
npm test
npm run test:browser
cargo test --manifest-path src-tauri/Cargo.toml --lib --locked
npm run desktop:build -- --debug
```

开发时可用 `SUPER_OFFER_DATA_DIR` 指定独立数据目录。浏览器测试可用 `SUPER_OFFER_TEST_BROWSER` 指定 Chromium 系浏览器。Windows 原生回归用 `SUPER_OFFER_TEST_EXE` 指定程序路径，依次运行 `node tests/native-s1.mjs` 和 `node tests/native-s23.mjs`。测试使用独立的合成数据和本机模拟服务。

</details>

---

**[反馈问题](https://github.com/IT-coder-Yy/Super-Offer/issues)**　请注明系统、浏览器和软件版本，写清操作步骤、预期和实际结果。表单问题可附脱敏后的字段名和控件类型。请隐藏联系方式、申请编号、账号、接口地址中的工作区标识和 Key，不要上传真实简历、录音、凭据或备份。

**许可**　原创代码采用 [MIT](LICENSE)，原创面试题采用 [CC BY 4.0](src-tauri/knowledge/LICENSE.md)。第三方组件及源码获取方式见[第三方声明](THIRD_PARTY_NOTICES.md)，也可在「数据备份 → 第三方许可」离线查看许可全文。
