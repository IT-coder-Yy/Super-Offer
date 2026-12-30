<div align="center">

<h1>Super-Offer</h1>

<p>Fill out job applications, track your progress, and prepare for interviews with one profile.</p>

<p>
  <img src="https://img.shields.io/badge/Tauri-2-167D85?logo=tauri&amp;logoColor=white" alt="Tauri 2">
  <img src="https://img.shields.io/badge/React-19-087EA4?logo=react&amp;logoColor=white" alt="React 19">
  <img src="https://img.shields.io/badge/Rust-B55029?logo=rust&amp;logoColor=white" alt="Rust">
  <img src="https://img.shields.io/badge/SQLite-546C81?logo=sqlite&amp;logoColor=white" alt="SQLite">
</p>

<p><a href="README.md">简体中文</a> · <strong><a href="README_EN.md">English</a></strong></p>

<p><a href="#preview">Preview</a> · <a href="#features">Features</a> · <a href="#quick-start">Quick start</a> · <a href="#optional-services">Setup</a> · <a href="#project-layout">Layout</a></p>

</div>

**Super-Offer saves your profiles and application history locally.** You can fill out forms, quiz yourself on your résumé, and practice with 120 built-in questions without an AI service.

## Preview

<p align="center">
  <a href="assets/readme-preview.gif"><img src="assets/readme-preview.gif" alt="Filling out an application, checking the time of a second technical interview, and revealing an answer about a past project" width="960"></a>
</p>

## Features

- **Profiles.** Save a profile for each role and import details from a text-based PDF or DOCX résumé.
- **Autofill.** Connect Chrome or Edge to fill an entire form or just the blanks. Your edits stay intact.
- **Application tracking.** Check progress on the board and see upcoming tests and interviews on the calendar.
- **Interview practice.** Quiz yourself on your résumé, take notes, or try a mock interview based on the role and your code.
- **Interview review.** Transcribe a recording, then generate a report from the corrected transcript or your own notes.

## Quick start

### Download the desktop app

| Platform | Download |
| --- | --- |
| Windows x64 | [Windows installer](https://github.com/IT-coder-Yy/Super-Offer/releases/download/preview-0.1.1/super-offer-x86_64-pc-windows-msvc.setup.exe) |
| macOS | [Apple Silicon](https://github.com/IT-coder-Yy/Super-Offer/releases/download/preview-0.1.1/super-offer-aarch64-apple-darwin.dmg) · [Intel](https://github.com/IT-coder-Yy/Super-Offer/releases/download/preview-0.1.1/super-offer-x86_64-apple-darwin.dmg) |
| Linux x64 | [AppImage](https://github.com/IT-coder-Yy/Super-Offer/releases/download/preview-0.1.1/super-offer-x86_64-unknown-linux-gnu.AppImage) |

### Follow along with the preview

1. Open **Profiles** (个人档案). Enter your details or select **导入简历预填** to import a résumé. Review and save with **保存进度**. You can leave fields blank.
2. On the **Application board** (投递看板), select **新增申请**. Enter the company and role, then link the profile version you just saved.
3. Open the application form in Chrome or Edge. In **Browser autofill** (浏览器填写), select **连接现有浏览器**, approve the connection, and choose the tab and profile. In the floating toolbar, select **一键填写** to fill the form or **补充填写** to fill only empty fields.
4. Check the fields, attachments, and consent options. **Submit the application yourself on the employer’s website.** Back on the board, select **确认已提交** to record when you submitted it. Add interview rounds as you receive invitations.
5. Open **Questions and notes** (题库与笔记) and choose a profile under **按简历复习**. Try answering a question before revealing the original text from your profile.

To go straight to practice, add a project, work experience, or your own questions and answers in step 1, then skip to step 5. If the question bank has matches for your tech stack, select **连练相关题** to practice them.

## Optional services

In **AI services** (AI 服务), enter a service name, model name, full endpoint URL, and API key. You can use different providers for chat and transcription. No `.env` file is required.

| Task | Service |
| --- | --- |
| Practice interviews, get suggestions for open-ended questions, or review a transcript | Chat |
| Transcribe recordings or dictate answers | Speech transcription |
| Generate an interview report from a recording | Transcription first, then chat |

**Only the transcription service receives audio.** For an interview review, the chat service receives the selected transcript text, its source, and how much of the interview it covers.

<details>
<summary>Endpoints, testing, and costs</summary>

- **Chat** supports regular and streaming requests to endpoints compatible with OpenAI Chat Completions. The full URL usually ends in `/chat/completions`.
- **Transcription** uses an `/audio/transcriptions` endpoint that accepts `multipart` audio uploads.

Use a full HTTPS URL. Local services can also use HTTP. Super-Offer stores API keys in your system’s credential store. After saving, select **发送测试** to send a test request. Your provider may charge for both tests and regular requests.

Super-Offer does not cap the number of requests. You can check usage or stop a task at any time. If the provider omits usage data, the app marks it as unknown.

</details>

<details>
<summary>What happens to my résumé and source code?</summary>

When you start a text interview, you can extract text from the résumé attached to a specific profile version. Review the text, remove anything you want to keep private, and check the consent box before sending it to the chat service. Editing the text or switching profiles requires fresh consent. Suggestions for open-ended questions in the browser require separate permission to send the current question and selected profile.

Super-Offer imports project folders and ZIP archives in read-only mode. It never runs project code or scripts, installs dependencies, or follows instructions in a project’s README. By default, it skips credentials, links, dependencies, and build output. The import list shows skipped items and explains failures.

Each import can process up to 20,000 entries, read up to 2 MiB per file and 256 MiB in total, and traverse up to 64 directory levels. On Windows, you may temporarily be unable to move or delete a folder while the app reads it.

Local search works without a model. Automatic filters can miss sensitive data, so review the files you allow the app to share. Each request sends only relevant excerpts from that selection. You can revoke permission. Saved citations include the source version, relative path, line numbers, and content checksum. Editing the original folder or removing the imported copy leaves existing citations intact.

</details>

<details>
<summary>Question categories, interview feedback, and audio formats</summary>

The question bank has six groups of 20 questions each. They cover computer science fundamentals (408), front-end and full-stack development, back-end development, AI agents, algorithms and large language models, and software engineering.

Text interviews start with six main questions by default. You can change that number. Each question allows up to two follow-ups. Practice sessions and mock interviews leave your actual application status unchanged.

Reports distinguish what the code shows, what you told the interviewer, and what the model inferred. Code alone cannot establish your contribution. Reports do not predict your chances of getting hired. Expand **原始模型报告** to see explanations, sample answers, and areas for improvement. You can check the citations and save corrections locally. The original report, answers, and citations remain available. Backups also preserve corrections.

You can import MP3 (Layer III), PCM16 WAV, and unencrypted AAC-LC M4A recordings up to 50 MiB and two hours long. Providers may have additional limits. You can retry individual segments if transcription fails. Plain text transcripts can mix up speakers. Double-check technical terms, numbers, and negations. Corrections create a new transcript version. Earlier reports keep their original citations. Dictated answers appear in the input box for you to edit and send.

</details>

## Project layout

```text
Super-Offer/
├── src/               # React and TypeScript UI
├── src-tauri/
│   ├── src/           # Rust desktop logic
│   ├── migrations/    # SQLite migrations
│   └── knowledge/     # Question bank and licenses
├── browser/           # Browser connection and autofill
├── assets/            # Icons and animations
├── scripts/           # Asset preparation and releases
├── tests/             # UI and integration tests
└── .github/workflows/ # Build and release workflows
```

<details>
<summary>Run and test from source</summary>

The development environment uses Node.js 24 and Rust 1.100.1. Follow the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform. Windows uses MSVC and WebView2. For Linux builds on Ubuntu, install WebKitGTK 4.1, `gstreamer1.0-plugins-good` and `ffmpeg`. FFmpeg converts the intro video at build time only.

```sh
git clone https://github.com/IT-coder-Yy/Super-Offer.git
cd Super-Offer
npm ci --ignore-scripts
cargo fetch --manifest-path src-tauri/Cargo.toml --locked
npm run desktop
```

Development and build commands run `npm run assets` automatically. It prepares icons, Chinese PDF CMaps, third-party licenses, and the browser helper. The setup downloads Node.js 24.14.1 for the target architecture and any additional licenses, verifies SHA-256 checksums, and caches the files in `.s0-work`. Before working offline, install dependencies and run the asset step once while connected.

The packaged app includes Node.js and Playwright Core for the browser helper. Install Chrome or Edge separately. You can use the app without development tools or Python.

```sh
npm test
npm run test:browser
cargo test --manifest-path src-tauri/Cargo.toml --lib --locked
npm run desktop:build -- --debug
```

Set `SUPER_OFFER_DATA_DIR` to use a separate data directory during development. Set `SUPER_OFFER_TEST_BROWSER` to select a Chromium-based browser for tests. For native Windows regression tests, point `SUPER_OFFER_TEST_EXE` to the app executable, then run `node tests/native-s1.mjs` followed by `node tests/native-s23.mjs`. The tests use isolated synthetic data and local mock services.

</details>

---

**[Report an issue](https://github.com/IT-coder-Yy/Super-Offer/issues)** and include your operating system, browser, and app versions. Describe what you did, what you expected, and what happened. For form issues, include redacted field names and control types. Remove contact details, application IDs, account details, workspace identifiers in endpoint URLs, and API keys. Keep real résumés, recordings, credentials, and backups out of issue reports.

**Licenses.** The original code is available under the [MIT License](LICENSE) and the original interview questions under [CC BY 4.0](src-tauri/knowledge/LICENSE.md). See the [third-party notices](THIRD_PARTY_NOTICES.md) for component and source information. To read the full licenses offline, open **数据备份 → 第三方许可** in the app.
