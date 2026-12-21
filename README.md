# Super-Offer

用同一份档案填写网申、准备面试和复习知识点。档案、申请进度、项目副本、稿本及笔记保存在本机。表单填写和内置题库无需模型。

## 第一次使用

1. 在 **个人档案** 新建档案，手填或导入文字 PDF / DOCX。核对提取建议后点“保存进度”。填写项目贡献、技术栈和自定义问答后，就能用它们自测。缺项可以留空。
2. 用自己的 Chrome 或 Edge 打开申请表。在 **浏览器填写** 按提示允许浏览器连接，选中页面和档案，打开悬浮窗。先试“一键填写”，手改后用“补充填写”。提交前逐项核对，尤其是待处理的红色字段、附件和授权项。由本人提交并确认后，才记为已投。
3. 在 **投递看板** 跟进申请和多轮面试。进入 **文字面试**，选择档案、岗位或已授权的项目材料。先做一题练习，熟悉后再做整场模拟。模拟不会改变实际投递阶段。
4. 在 **转写与复盘** 导入有权处理的录音，确认服务后发送。核对初稿，必要时在换人处拆段、标明说话人，保存为新版本再生成复盘。也能直接写面试回忆。
5. 在 **题库与笔记** 选择已保存的档案，展开项目和问答核对原文。点“连练相关题”可以按技术栈、技能和课程在本机匹配题干或标签。用“先答后看”自测，写下笔记，或从面试报告进入复练。六组共 120 题。

## 当前可用范围

正式安装包以 [Releases](https://github.com/IT-coder-Yy/Super-Offer/releases) 为准。需要试用开发中的版本时，打开 [Actions](https://github.com/IT-coder-Yy/Super-Offer/actions/workflows/package.yml)，选择一次成功的 `main` 构建，在 Artifacts 下载对应平台的 `preview-*` 压缩包。解压后运行安装包。试用版关闭应用内更新，切换到正式版需手动安装。以下记录来自受控测试，最低系统版本仍待确认。

| 目标 | 已验证 | 仍需验证 |
| --- | --- | --- |
| Windows x64 | WebView2、当前用户 NSIS 安装、独立 Edge 157 和 Chrome for Testing 159、界面更新及整包恢复 | 干净系统、真实登录态和用户设备 |
| macOS Intel x64 | 随包 Node 架构和目标依赖许可 | 构建、安装、运行和升级 |
| macOS Apple Silicon ARM64 | 随包 Node 架构和目标依赖许可 | 构建、安装、运行和升级 |
| Linux x64 AppImage | Ubuntu 24.04.3 / WSL2 + Xvfb 中挂载运行、Secret Service、Chrome for Testing 159、备份和两种更新 | 独立桌面发行版、浏览器授权交互和设备 |

Windows 上用合成资料试填了三个免登录招聘页面。加载页面后断网，逐项回读[锐拓](https://www.rightol.com/info/hr/recruit_cv.html)的 9 个字段、[诚鹊](https://www.chengque.net/jobs/backend-development-engineer)的 4 个字段和[润迅](https://www.runxun.com/about/join)的 3 个字段。未上传附件、勾选授权或提交。网站会改版，复杂控件、跨域嵌入页和登录流程可能需要手动处理。转写实测采用合成语音，尚未完成真人录音和物理麦克风验收。

## 本地开发

开发使用 Node.js 24 和 Rust 1.100.1，随包浏览器辅助程序固定使用 Node.js 24.14.1。按 [Tauri 系统要求](https://v2.tauri.app/start/prerequisites/)准备本机工具链。Windows 使用 MSVC 和 WebView2，Linux 需要 WebKitGTK 4.1，运行 AppImage 还要允许执行文件、挂载 FUSE 并提供可用的系统凭证服务。打好的程序自带浏览器辅助进程所需的 Node.js 和 Playwright Core，无需用户安装开发工具或 Python。

```sh
npm ci --ignore-scripts
cargo fetch --manifest-path src-tauri/Cargo.toml --locked
npm run desktop
```

`npm run assets` 准备图标、中文 PDF CMap、第三方许可和浏览器辅助程序。构建时自动执行，按当前目标下载固定版本的 Node.js 和补充许可，核对 SHA-256 后缓存到 `.s0-work`。离线开发前先联网准备依赖并执行一次。浏览器需另行安装。

```sh
npm test
npm run test:browser
cargo test --manifest-path src-tauri/Cargo.toml --lib --locked
npm run desktop:build -- --debug
```

浏览器测试使用独立页面，可用 `SUPER_OFFER_TEST_BROWSER` 指定 Chromium 系浏览器的可执行文件。Windows 原生回归用 `SUPER_OFFER_TEST_EXE` 指定程序路径，然后分别执行 `node tests/native-s1.mjs` 和 `node tests/native-s23.mjs`。测试使用独立合成数据和本机模型替身。

## 数据与服务

数据保存在系统应用数据目录 `io.superoffer.desktop` 下，可在“数据备份”查看。开发时可用 `SUPER_OFFER_DATA_DIR` 指向独立目录。SQLite 与应用材料副本由宿主管理，同一工作区禁止两个进程同时打开。用户原件不修改。

文字简历上限 10 MB，PDF 上限 100 页，提取文字上限 1 MB。扫描件不提供 OCR。字段建议须人工确认，未知内容保持缺项。

在 **AI 服务** 分别填写服务名称、完整接口地址、模型名及 Key，无需创建 `.env`。聊天使用兼容 OpenAI Chat Completions 的端点（通常以 `/chat/completions` 结尾），语音转写使用接收 multipart 文件的 `/audio/transcriptions` 端点。两个服务可以独立更换，例如用硅基流动 SenseVoiceSmall 转写，用百炼 DeepSeek 复盘。音频只发给转写服务，生成复盘时把选定稿本的文字、来源及覆盖情况发给聊天服务。

服务商可能收费。Key 存放在系统凭证库。可以停止任务并查看用量，服务未返回的数据标为未知。客户端不限制调用次数。

录音支持 MP3 Layer III、PCM16 WAV 和未加密的 AAC-LC M4A，最大 50 MiB、2 小时。服务商还可能限制时长或大小。部分转写失败时可单独重试。纯文本转写可能无法区分说话人，技术名词、数字和否定词尤需核对。校正会另存稿本，旧报告保留原引用。语音输入先进入回答框，由本人编辑后发送。

在 Edge 打开 `edge://inspect/#remote-debugging`，在 Chrome 打开 `chrome://inspect/#remote-debugging`。若浏览器提供现有会话调试选项，先按提示启用，再在客户端连接，核对并允许本次请求。若设备策略禁止或此选项缺失，保留原设置并手工填写。网页无需登录时可直接打开，需要登录时请在浏览器里自行完成。只连接可信的本机程序，用完断开连接，关闭不再需要的调试选项。

配套简历只会传给用途明确的简历上传框。已有简历须先确认替换，作品集、证书和用途不明的附件由本人处理。选择文件后，客户端会核对文件名和该上传框本次的完成提示。

浏览器连接需要当前浏览器支持并允许现有会话调试。换档缺值会保留旧值并标记待核验。填写停在最终提交前，只有用户确认已在网站提交，申请才计为已投。API Key 和完整档案留在本机，网页只接收本次填写需要的信息。

项目目录或 ZIP 只读导入，不执行程序、脚本、依赖安装或 README 指令。默认排除凭证、链接、依赖与构建产物。清单展示排除及失败原因。当前保护值为 20,000 个条目、单文件 2 MiB、总读取 256 MiB、目录深度 64，超出项需要核对，不宣称无限容量。Windows 读取期间持有目录句柄，可能暂时阻止相关目录移动或删除。

本地检索不需要模型。每次外发仅使用已确认范围中的相关片段。可撤回授权。引用保存材料版本、相对路径、行号和内容校验，原目录变化或清理完整副本不会改写已保存证据。秘密识别并非穷尽，外发前仍需核对所选范围。练习按题组反馈，模拟结束后统一反馈。默认 6 个主问题，每题最多 2 次追问，题量可调。源码事实、用户说明和推测分别标记，不把代码存在当作个人贡献或录用概率。

当前导出备份格式为 v4，也能恢复 v1、v2、v3 旧备份。旧工作区升级前先备份，新数据集迁移成功后才切换。备份仅包含已保存内容，不含 Key、浏览器登录态或语音输入的临时录音。配套简历默认包含，音频和完整项目副本可选，已保存引用和报告始终保留。压缩包最大 256 MiB、展开后最大 512 MiB。超限需先处理副本范围。恢复先预检、展示范围并确认，再备份当前数据并整体替换，不合并。恢复后重新配置 Key、确认材料外发范围并授权浏览器连接，原数据集及恢复前备份继续保留。

面试可从固定档案版本的配套简历提取文字。在新建场次中核对、删减并勾选同意后，所选聊天服务才会收到这段文字。重新编辑或切换档案需要再次确认。

阅读文字面试报告时，可以逐项对照当时的回答和固定版本的源码。展开“原始模型报告”可查看模型解释、参考回答和薄弱点。发现解释与源码不符时，选择该报告已引用的材料即可在本地保存更正。更正可随备份恢复，历史回答和原报告都可回看。

## 更新与恢复

普通开发构建缺少发行公钥，软件更新关闭。启用更新的版本启动时会向本仓库的 [GitHub Releases](https://github.com/IT-coder-Yy/Super-Offer/releases) 查询对应平台的清单。用户点击后才下载，下载完成需处理草稿、运行中的任务及备份预检。验签或完整备份校验失败时保留原版本。

- 已在当前原生版本上实测且兼容指纹相同的界面包在窗口内切换。新界面读回工作区后确认，超时或确认前退出会回到原界面。已验签的界面包若无法加载，同版本改用须单独验签的完整安装包。
- 完整升级会下载新旧两个已签名安装件，在独立数据副本上检查后启用。安装过程中请等待新版启动。若安装已取消或首次启动失败，在错误页选择“恢复上一版本和数据”。
- 新版连窗口都打不开时，先退出主程序。Windows 打开数据目录下的 `updates\Super-Offer-Recovery.exe`，默认数据目录是 `%APPDATA%\io.superoffer.desktop`。Linux 和 macOS 在原 AppImage 或 .app 旁找到 `Super-Offer-Recovery-旧版本号-*` 文件夹，打开其中的程序。保留恢复程序的原位置。使用自定义数据目录时，启动恢复程序也要指定同一个 `SUPER_OFFER_DATA_DIR`。
- 恢复程序会离线验签，并核对旧数据库、凭证关联、附件和待重试的录音。旧数据校验失败时，可核对升级前备份的范围，另行确认后恢复到新目录。备份不含临时录音。请勿直接运行缓存安装件或手动删除 `datasets`、`active`、`updates`。
- 更新前请留足空间。程序会保留原工作区、完整备份与恢复安装件。手动导出只包含已保存的数据。备份含简历等个人信息，请自行保管。

### 自动打包与发布

[桌面工作流](.github/workflows/package.yml) 使用四个独立的构建环境。只有正式发布任务具有仓库内容写权限。

| 触发方式 | 结果 |
| --- | --- |
| 提交 PR、更新 `main`，或手动运行时取消勾选签名 | 自动测试并生成四个试用安装包，保留 14 天。无需配置签名密钥。 |
| 在 `main` 手动运行并勾选签名 | 构建四套签名候选包，在 Actions 提供验收用的原件和整套文件的摘要。 |
| 推送 `v主版本.次版本.修订号` 标签 | 读取已验收的候选原件，核对提交、版本、签名和摘要。上传到 Release 草稿，回读校验成功后自动公开并标为最新版。 |

| 平台 | 首次安装 | 仓库变量 | 签名环境 |
| --- | --- | --- | --- |
| Windows x64 | `.setup.exe` | `UPDATE_WINDOWS_X64` | `sign-x86_64-pc-windows-msvc` |
| macOS Intel | `.dmg` | `UPDATE_MACOS_X64` | `sign-x86_64-apple-darwin` |
| macOS Apple Silicon | `.dmg` | `UPDATE_MACOS_ARM64` | `sign-aarch64-apple-darwin` |
| Linux x64 | `.AppImage` | `UPDATE_LINUX_X64` | `sign-x86_64-unknown-linux-gnu` |

首次启用签名时，用 [Tauri 签名工具](https://v2.tauri.app/plugin/updater/#signing-updates) 分别生成四对密钥，安全备份私钥和口令。将每个公钥文件的内容填入对应的仓库变量。在各自的 GitHub Environment 中分别配置 `TAURI_SIGNING_PRIVATE_KEY` 和 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`，仅允许受信任的 `main` 分支和 `v*` 标签访问。限制版本标签的创建、修改和删除权限。不要在仓库文件、日志或普通构建中提供私钥。

1. 统一 `package.json`、`package-lock.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`、`src-tauri/Tauri.toml` 中的版本。在 `main` 手动构建签名候选包。
2. 已验证界面热更时，可在手动构建的 `ui_receipts` 中填写回执 JSON 数组。每条包含目标 `target`、旧宿主版本 `host`、新版本 `version`、原生指纹 `fingerprint`、界面包摘要 `uiSha256` 和实测结果 `loaded`、`previousReadBack`。后两项均为 `true` 且与本次制品匹配才启用该组合。回执按平台和宿主版本分别核对。缺失、过期或互相矛盾的组合走整包升级，不影响其他已验证组合。
3. 从同一次运行下载四份 `super-offer-*` 原件，完成安装、升级、恢复及许可验收。获准发布后，将运行摘要中给出的 `运行编号:摘要` 整行填入仓库变量 `SUPER_OFFER_ACCEPTED`，再给该提交推送对应标签。标签任务不会重新构建。候选包过期或内容有变时，重新构建并验收。

上传中断后，在同一次标签运行中重试失败的发布任务。每次重试都会核对当次任务收到的 `SUPER_OFFER_ACCEPTED`、候选运行状态和附件摘要。撤销或更换登记后，旧任务重试会停止。若上传期间撤回验收，请同时取消正在执行的发布任务。

首次创建草稿后若发布失败，Actions 会保存 `release-draft.txt`，仅记录草稿 ID 和完整正文摘要。记录缺失、过期或草稿有变时停止续传，先核查原因，勿直接公开。

若 [GitHub 返回 502 并留下空附件](https://docs.github.com/en/rest/releases/assets#upload-a-release-asset)，先核对草稿、文件名和已有附件摘要，仅在确认失败的附件状态为 `starter` 且大小为 0 时手动删除该空占位，再重试。保留已发布的历史安装件和清单供恢复。

### 本机准备签名候选包

1. 设置 `SUPER_OFFER_BUILD_TARGET` 和 `SUPER_OFFER_UPDATE_PUBLIC_KEY`，运行 `npm run desktop:bundle -- --build`。保存本次成功构建输出的 `SUPER_OFFER_BUILD_SHA256` 值。
2. 在同一工作目录保留目标和公钥，将上一步的值设为同名环境变量 `SUPER_OFFER_BUILD_SHA256`。仅在运行 `node scripts/release.mjs --sign` 时提供对应私钥和口令。签名前会核对本次构建的源码和制品，摘要只能使用一次。输入不一致或需重新签名时，重新构建。已验证的界面更新可通过 `SUPER_OFFER_UI_RECEIPTS` 指向测试回执文件，格式见[发布脚本](scripts/release.mjs)和[测试](tests/release.test.mjs)。
3. 保留 `.s0-work/releases/v版本号` 下各目标的原始文件名。完整安装件、界面包、签名及清单必须来自同次构建。macOS 的 `.dmg.proof.sig` 仅供发行时核对磁盘镜像和本轮清单，随候选包保留。更新使用签名的应用归档。更新包验签和操作系统代码签名是两项独立检查。

## 反馈问题

请在 [GitHub Issues](https://github.com/IT-coder-Yy/Super-Offer/issues) 提供系统、浏览器和软件版本，说明操作、预期及实际结果。表单问题可附脱敏后的字段名和控件类型。请隐藏联系方式、申请编号、账号、接口地址中的工作区标识和 Key，勿上传真实简历、录音、凭据或完整备份。

## 许可证

原创代码采用 [MIT 许可证](LICENSE)。第三方组件及源码获取方式见 [第三方声明](THIRD_PARTY_NOTICES.md)。许可全文随应用资源提供，可在“数据备份 → 第三方许可”离线查看。
