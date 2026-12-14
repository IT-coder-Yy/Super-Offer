import type { ComponentProps } from "react";

const lines = {
  collapse: "M5 12h14",
  grid: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  board: "M4 3.5h16q1.5 0 1.5 1.5v14q0 1.5-1.5 1.5H4q-1.5 0-1.5-1.5V5q0-1.5 1.5-1.5ZM8.7 4v16M15.3 4v16",
  user: "M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21v-2c0-3.2 3.3-5.4 8-5.4s8 2.2 8 5.4v2Z",
  id: "M4 4h16a2 2 0 0 1 2 2v12q0 2-2 2H4q-2 0-2-2V6q0-2 2-2ZM14.5 9h4m-4 5h3M10 10a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm-5 6c.7-2.8 5.3-2.8 6 0",
  web: "M3 16V5q0-2 2-2h14q2 0 2 2v8M3 8h18M6 5.5h.2M3 16q0 2 2 2h6m2.5-6.6 8 4-3.5 1.5L16 21z",
  folder: "M2.5 7V6a2 2 0 0 1 2-2h4l2.4 2.5h8.6a2 2 0 0 1 2 2v9.4a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2V7zM3 10h18",
  chat: "M18.5 16.8a9.8 9.8 0 0 0 2.7-6.3C21.2 5.9 17 2.6 12 2.6S2.8 6.2 2.8 11.1q0 3.1 2.1 5.6l-1.2 4.1 4.7-1.5q1.8.6 3.7.6 3.9 0 6.4-3.1ZM8 9h8m-8 4h5",
  book: "M12 20C10 18 5.8 18 2 18V4q6-.9 10 2 4-2.9 10-2v14c-3.8 0-8 0-10 2ZM12 6v14",
  wave: "M2.5 10v4M6.3 6v12M10.1 3v18M13.9 8v8M17.7 5v14m3.8-9v4",
  sparkle:
    "M10 4c1.5 6.1 2.8 7.4 8.4 8.8-5.6 1.4-7 3.1-8.4 8.6-1.6-5.8-2.9-7.2-8.3-8.6C7 11.4 8.5 10 10 4ZM18.5 2v6M15.5 5h6",
  db: "M3.6 6c0-4.5 16.8-4.5 16.8 0s-16.8 4.5-16.8 0ZM3.6 6v12c0 4.5 16.8 4.5 16.8 0V6M3.6 12c0 4.5 16.8 4.5 16.8 0",
  gear: "M9.5 3.1l.6-1h3.8l.9 2.3 2.2.9 2.4-.8 2 3.3-1.7 2.1v3.9l1.7 2.3-2 3.3-2.5-.8-2.1.9-.9 2.4h-3.8l-.9-2.4-2.3-.9-2.3.8-2-3.3 1.7-2.2v-4L2.6 7.8l2-3.3 2.3.8 2.3-.9zM15.4 12a3.4 3.4 0 1 1-6.8 0 3.4 3.4 0 0 1 6.8 0Z",
  bell: "M12 3c-3.7 0-6.5 2.7-6.5 7 0 3.1-.8 4.2-2 6-.5.8.2 1.5 1.2 1.5h14.6c1 0 1.7-.7 1.2-1.5-1.2-1.8-2-2.9-2-6 0-4.3-2.8-7-6.5-7Zm-2 17.5q2 2 4 0M12 3V1.6",
  search: "M17.7 10.6a7.1 7.1 0 1 1-14.2 0 7.1 7.1 0 1 1 14.2 0Zm-2 5.1 5.1 5.1",
  plus: "M12 5v14M5 12h14",
  close: "M6 6l12 12M6 18 18 6",
  check: "M4 12l5 5 11-11",
  arrow: "M4 12h16m-6-6 6 6-6 6",
  back: "M20 12H4m6-6-6 6 6 6",
  upRight: "M5 19 19 5M6 5h13v13",
  right: "M9 6l6 6-6 6",
  left: "M15 6l-6 6 6 6",
  down: "M6 9l6 6 6-6",
  up: "M6 15l6-6 6 6",
  cal: "M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2Zm-2 5h18M8 2v5m8-5v5M7.5 14h.4m3.9 0h.4m3.9 0h.4m-9 3.5h.4m3.9 0h.4",
  clock: "M21.2 12a9.2 9.2 0 1 1-18.4 0 9.2 9.2 0 0 1 18.4 0ZM12 7v5l3.7 2.2",
  panel: "M4 3.8h16q1.5 0 1.5 1.5v13.4q0 1.5-1.5 1.5H4q-1.5 0-1.5-1.5V5.3q0-1.5 1.5-1.5ZM9 4v16",
  filter:
    "M3 7h9m5 0h4M3 17h4m5 0h9M17 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0ZM12 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z",
  funnel: "M3 5h18l-7 8v5l-4 2v-7z",
  sort: "M7 3v18M3 7l4-4 4 4m6 14V3m-4 14 4 4 4-4",
  list: "M4 6h1m4 0h11M4 12h1m4 0h11M4 18h1m4 0h11",
  brief:
    "M4.5 6.5h15q2 0 2 2v10q0 2-2 2h-15q-2 0-2-2v-10q0-2 2-2Zm4-.5V4.5q0-1.5 1.5-1.5h4q1.5 0 1.5 1.5V6M2.5 11.5q9.5 4 19 0M12 12v3",
  docs: "M13 2H6q-2 0-2 2v16q0 2 2 2h12q2 0 2-2V9Zm0 0v7h7M8 13h8m-8 4h5",
  edit: "M14.5 5.5l4 4M4 16 17 3q1-1 2 0l2 2q1 1 0 2L8 20l-5 1z",
  video: "M4 6h10q2 0 2 2v8q0 2-2 2H4q-2 0-2-2V8q0-2 2-2Zm12 4 6-3v10l-6-3",
  pin: "M19.5 10c0 5.1-7.5 11.5-7.5 11.5S4.5 15.1 4.5 10a7.5 7.5 0 1 1 15 0ZM15 10a3 3 0 1 0-6 0 3 3 0 1 0 6 0Z",
  shield: "M12 2.5q6 3.4 8 3.4v6c0 4.6-4.4 8-8 9.6-3.6-1.6-8-5-8-9.6v-6q2 0 8-3.4ZM8.5 12l2.5 2.5 4.6-5",
  star: "m12 2 3.1 6.5 7.1.9-5.2 5 .9 7-5.9-3.2-6.1 3.2 1-7-5-5 7-.9z",
  send: "M2.7 10 21 3l-7 18-3.3-7.8zM11 13 21 3",
  bookmark: "M5 5q0-2 2-2h10q2 0 2 2v16l-7-4-7 4z",
  play: "M7 4.5v15L20 12z",
  pause: "M8 5v14m8-14v14",
  copy: "M8 9q0-1 1-1h11q1 0 1 1v11q0 1-1 1H9q-1 0-1-1zM4 16H3V3h13v1",
  mail: "M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2ZM3 6l9 7 9-7",
  link: "M9.5 14.5 15 9M13 6l2-2a4.3 4.3 0 0 1 6 6l-4 4a4.3 4.3 0 0 1-6 0M11 18l-2 2a4.3 4.3 0 0 1-6-6l4-4a4.3 4.3 0 0 1 6 0",
  refresh: "M20 9A8.6 8.6 0 1 0 19.9 16M20 4v5h-5",
  logout: "M10 4H4v16h6m5-13 5 5-5 5m-7-5h12",
  keyboard: "M2 5h20v14H2zM6 9h.1M10 9h.1m3.8 0h.1m3.8 0h.1M6 12h.1m3.9 0h.1m3.8 0h.1m3.8 0h.1M9 15h6",
  layers: "M12 3 2 8l10 5 10-5zm-10 9 10 5 10-5M2 16l10 5 10-5",
  archive: "M3 4h18v4H3zm1.5 4v12h15V8M10 12h4",
  history: "M4 9a8.5 8.5 0 1 1 1 8m-2-13v6h6m3-3v5l3 2",
  info: "M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0ZM12 11v6m0-10v.5",
  pen: "M3 21l4-12 9-4 3 3-4 9ZM3 21l7.5-7.5M15 5l3-3 4 4-3 3m-6 3a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0",
  mic: "M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0zM5 10v1a7 7 0 0 0 14 0v-1m-7 8v4",
  checkCircle: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Zm-13 0 3 3 5-6",
  school: "m2 9 10-5 10 5-10 5zm4 3v5q6 5 12 0v-5m3-1v6",
  lock: "M4.5 10h15v11h-15zm3.5 0V7a4 4 0 0 1 8 0v3m-4 4v3",
  eye: "M2 12q10-15 20 0-10 15-20 0ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z",
  window: "M3 4h18v16H3zm0 5h18M6 6.5h.1M9 6.5h.1",
  terminal: "m4 6 6 6-6 6m8 0h8",
  stop: "M5 5h14v14H5z",
  upload: "M12 16V3M7 8l5-5 5 5M4 15v5h16v-5",
  expand: "M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6",
  target: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Zm-5 0a4 4 0 1 1-8 0 4 4 0 1 1 8 0Z",
  inbox: "M2 13l4-9h12l4 9v6a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1zm0 0h6a4 4 0 0 0 8 0h6",
};

export type IconName = keyof typeof lines;

export function Icon({ name, size = 18, weight = 1.75 }: { name: IconName; size?: number; weight?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={weight}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={lines[name]} />
    </svg>
  );
}

export function IconButton({
  icon,
  label,
  size = 17,
  className = "",
  ...props
}: ComponentProps<"button"> & { icon: IconName; label: string; size?: number }) {
  return (
    <button type="button" className={`i-btn ${className}`} title={label} aria-label={label} {...props}>
      <Icon name={icon} size={size} />
    </button>
  );
}

export function BrandMark({ size = 33 }: { size?: number }) {
  return (
    <svg
      className="brand-mark"
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 36 36"
      fill="currentColor"
    >
      <path d="M14.4 2.9H35L28.8 11H14.7a2 2 0 0 0-1.6.8L7 19.7l-2.6-2.1a4.7 4.7 0 0 1-.8-6.5l4.2-5.4a8.5 8.5 0 0 1 6.6-2.8Z" />
      <path d="M21.6 33.1H1L7.2 25h14.1c.7 0 1.2-.3 1.6-.8l6.1-7.9 2.6 2.1a4.7 4.7 0 0 1 .8 6.5l-4.2 5.4a8.5 8.5 0 0 1-6.6 2.8Z" />
      <path d="M15.2 13.4h12.7l-7.1 9.2H8.1z" opacity=".78" />
    </svg>
  );
}
