import { cp, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../", import.meta.url));
// 侧栏和网页图标共用桌面构建生成的小尺寸版本。
await cp(`${root}/.s0-work/icons/128x128.png`, `${root}/.s0-work/web-assets/assets/icon.png`);
await mkdir(`${root}/.s0-work/web-assets/cmaps`, { recursive: true });
await cp(
  `${root}/node_modules/pdfjs-dist/cmaps`,
  `${root}/.s0-work/web-assets/cmaps`,
  { recursive: true },
);
