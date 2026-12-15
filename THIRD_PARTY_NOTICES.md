# 第三方组件与许可

Super-Offer 的原创代码采用 MIT。以下组件及其传递依赖保持各自许可；未将参考项目的业务源码合并进本项目。

| 使用位置 | 组件及锁定版本 | 许可 |
| --- | --- | --- |
| 桌面与 IPC | Tauri 2.12.5、API/CLI 2.12.4、dialog 2.8.4 | MIT OR Apache-2.0 |
| 更新验签与安装、版本比较 | [tauri-plugin-updater 2.14.1](https://github.com/tauri-apps/plugins-workspace/tree/128190689dbe59b59d344e01bf07b00862aa3791/plugins/updater)、[semver 1.0.28](https://crates.io/crates/semver/1.0.28) | MIT OR Apache-2.0 |
| 构建界面更新包、DOCX 依赖 | [JSZip 3.10.2](https://www.npmjs.com/package/jszip/v/3.10.2) | MIT OR GPL-3.0-or-later，本分发选择 MIT |
| 界面 | React/React DOM 19.3.1 | MIT |
| 界面字体 | [悠哉 Yozai Regular 0.868](https://github.com/lxgw/yozai-font) · LXGW / Y.OzVox | [SIL Open Font License 1.1](src/fonts/OFL.txt) |
| PDF 提取 | PDF.js 6.5.438 | Apache-2.0；CMap 另遵循 Adobe BSD 声明 |
| DOCX 提取 | Mammoth 1.13.0 | BSD-2-Clause；传递依赖另列 |
| SQLite | rusqlite 0.42.0 | MIT；SQLite 公有领域声明随依赖保留 |
| 系统凭证 | keyring 4.2.0 | MIT OR Apache-2.0 |
| HTTP / 流式 | reqwest 0.13.5、eventsource-stream 0.2.3 | MIT OR Apache-2.0 |
| 压缩 / 临时目录 | zip 9.5.1、tempfile 3.27.0 | MIT；MIT OR Apache-2.0 |
| 浏览器辅助进程 | Node.js 24.14.1、Playwright Core 1.65.0 | Node 主许可 MIT，内含依赖各按原许可；Playwright Apache-2.0，内含素材另列 |
| 只读目录能力 | cap-std / cap-fs-ext 4.0.3 | MIT OR Apache-2.0 OR Apache-2.0 WITH LLVM-exception，本分发选择 MIT；传递依赖各自履约 |
| MP3、WAV、M4A 读取 | Symphonia 0.6.1 及同版本组件 | MPL-2.0，保留版权声明和对应源码取得方式 |
| PCM16 WAV 写入 | Hound 3.5.1 | Apache-2.0，保留许可原文 |
| 开发与测试 | Vite 8.3.8、TypeScript 7.0.2 | MIT；Apache-2.0 |

`npm run licenses` 从已安装依赖和 Cargo 锁文件收集当前目标的许可全文。缺少独立全文时按需从下列固定来源补充，校验 SHA-256 后缓存到 `.s0-work/license-cache`。使用缓存时仍校验哈希。构建将 `third-party-notices.txt` 与 `cmaps/LICENSE` 嵌入应用资源，可在“数据备份 → 第三方许可”离线查看。清单也包含编译期依赖。发行前需针对各架构实际安装包复核。

`npm run browser:prepare` 从 Node 官方固定分发包提取可执行文件及完整 `LICENSE`，作为 `NODE-LICENSE.txt` 随辅助进程提供；其中包含 Node 依赖的版权和许可，不截取为单一 MIT 文本。Playwright 的 `LICENSE`、`NOTICE`、`ThirdPartyNotices` 及随包内部许可一并保留并纳入离线声明。未捆绑 Chrome、Edge 或其它浏览器。准确源码见 [Node v24.14.1](https://github.com/nodejs/node/tree/v24.14.1)、[Playwright v1.65.0](https://github.com/microsoft/playwright/tree/v1.65.0)、[cap-std 4.0.3 发布源码](https://github.com/sunfishcode/cap-std/tree/b7acf8e8807fe3fab991884d2208b7e03d35a409)。

### 补充来源

- alloc-stdlib 的 BSD-3-Clause 原文来自 [Dropbox 锁定源码](https://github.com/dropbox/rust-alloc-no-stdlib/blob/0a81fd6928ea3b33c8cd484aa4575d50ffb98012/LICENSE)，版权为 Dropbox, Inc.。
- dlopen2 和 dlopen2_derive 的 MIT 全文来自 [OpenByteDev/dlopen2](https://github.com/OpenByteDev/dlopen2/blob/cc80e4a0a90d499b677fdf7743699b4b3a43a989/LICENSE)。
- macOS 的 block2、objc2、objc2-encode 和 objc2-foundation 保留[项目许可说明](https://github.com/madsmtm/objc2/blob/d7d2fa23ceaa5e6096c923b081040e5d81b3b9df/LICENSE.md)，补入[上游 MIT 全文](https://github.com/madsmtm/objc2/blob/ee9a7ada2131f5944b8750428e265c15632f2a19/LICENSE-MIT.txt)。
- webview2-com、macros、sys 的 MIT 原文来自 [webview2-rs 锁定源码](https://github.com/wravery/webview2-rs/blob/edc2caf886175ccaebe86078c9cfe1ae2a187328/LICENSE)，版权为 Bill Avery。
- selectors 0.38.0 为 Servo Project Developers 的 MPL-2.0 组件。未修改其源码；可从 [准确版本源码](https://github.com/servo/stylo/tree/572ecba2d1600e7c3d490586692a209faf703baa/selectors) 或 [该版本 crate](https://crates.io/crates/selectors/0.38.0) 获取源代码。许可全文采用 [Mozilla 官方 MPL 2.0](https://www.mozilla.org/en-US/MPL/2.0/)，保留此源码获取说明及原始文件版权头。
- isarray 1.0.0 的 MIT 全文位于其发布包 README 的 License 段，保留 Julian Gruber 版权。
- eventsource-stream 0.2.3 和 tauri-plugin 2.7.2 发布包未附独立许可证文件，Cargo 明示 `MIT OR Apache-2.0`；本分发选择 Apache-2.0 并附完整许可，不将它们声明为原创 MIT。eventsource-stream 的准确源码为 [3d46f1c](https://github.com/jpopesculian/eventsource-stream/tree/3d46f1c758f9ee4681e9da0427556d24c53f9c01)。

Symphonia 使用上游未修改的源文件。接收者可从固定提交取得本版本所含的编解码、容器、元数据及核心组件源码。Hound 的固定版本附 Apache-2.0 许可。运行时仅使用相应库，测试依赖的上游媒体没有纳入分发。[Symphonia 对应源码](https://github.com/pdeljanov/Symphonia/tree/ee35874b571a35a9a6e15d3bc9a3aaf8f11fbeee)、[Hound 对应源码及许可](https://github.com/ruuda/hound/tree/2cddb275183a6146c0dff2c758ff936d00147af1)

六组原创题文由 Super-Offer 贡献者按 CC BY 4.0 提供。每道题附事实核查来源。再分发题文或改编版本时请保留作者、题号、来源及许可链接，说明改动。第三方参考页面的版权归原作者。[Super-Offer 题源](https://github.com/IT-coder-Yy/Super-Offer)、[CC BY 4.0 许可](https://creativecommons.org/licenses/by/4.0/)
