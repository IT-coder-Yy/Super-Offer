import { cp, mkdir } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../", import.meta.url));
const assets = `${root}/.s0-work/web-assets/assets`;
// 侧栏和网页图标共用桌面构建生成的小尺寸版本。
await cp(`${root}/.s0-work/icons/128x128.png`, `${assets}/icon.png`);
// AppImage 自带 VP8 解码器，播放时无需安装 H.264 插件。
if (process.platform === "linux") {
  execFileSync("ffmpeg", [
    "-nostdin", "-loglevel", "error", "-y", "-i", `${root}/assets/arrival.mp4`,
    "-an", "-c:v", "libvpx", "-speed", "3", "-crf", "10", "-b:v", "10M",
    `${assets}/arrival.webm`,
  ]);
} else {
  await cp(`${root}/assets/arrival.mp4`, `${assets}/arrival.mp4`);
}
await mkdir(`${root}/.s0-work/web-assets/cmaps`, { recursive: true });
await cp(
  `${root}/node_modules/pdfjs-dist/cmaps`,
  `${root}/.s0-work/web-assets/cmaps`,
  { recursive: true },
);
