const symbols = {
  grid: (
    <>
      <rect x="1.9" y="1.9" width="8.7" height="8.7" rx="2.7" />
      <rect x="13.4" y="13.4" width="8.7" height="8.7" rx="2.7" />
      <g fill="currentColor">
        <rect x="13.4" y="1.9" width="8.7" height="8.7" rx="2.7" />
        <rect x="1.9" y="13.4" width="8.7" height="8.7" rx="2.7" />
      </g>
    </>
  ),
  id: (
    <>
      <rect x="1" y="3.5" width="22" height="17" rx="4.8" />
      <g fill="currentColor">
        <circle cx="8.2" cy="10" r="2.6" />
        <path d="M3.9 16.7c.4-4.6 8.2-4.6 8.6 0Z" />
        <rect x="14" y="8.3" width="6" height="2" rx="1" />
        <rect x="14" y="12.8" width="4.7" height="2" rx="1" />
      </g>
    </>
  ),
  web: (
    <>
      <rect x="1.4" y="2.4" width="21" height="17.9" rx="4.9" />
      <path fill="currentColor" d="M1.4 7.9v-1q0-4.5 4.9-4.5h11.2q4.9 0 4.9 4.5v1Z" />
      <circle fill="#fffaf3" cx="5.5" cy="5.2" r="1" />
      <circle fill="#fffaf3" cx="9" cy="5.2" r="1" />
      <path stroke="var(--cut)" strokeWidth="1.25" fill="currentColor" d="m11.3 10.4 12 5.3-5 1.9-2.1 5.7Z" />
    </>
  ),
  folder: (
    <>
      <path fill="currentColor" d="M1.1 13.4V7.8q0-4.6 4.5-4.6H9q1.6 0 2.5 1.3L12.7 6h6q4.2 0 4.2 4.7v2.7Z" />
      <path d="M1.1 9h21.8v7.2q0 4.7-4.7 4.7H5.8q-4.7 0-4.7-4.7Z" />
    </>
  ),
  chat: (
    <>
      <path d="M12 2C5.4 2 1.2 5.8 1.2 11.5q0 3.5 2.7 6.4L3 21q-.3 1.3 1 1l4.5-1.6q1.6.4 3.5.4c6.4 0 10.8-3.8 10.8-9.3S18.4 2 12 2Z" />
      <g fill="currentColor">
        <rect x="6.7" y="8.5" width="10.6" height="2.2" rx="1.1" />
        <rect x="6.7" y="13" width="7.1" height="2.2" rx="1.1" />
      </g>
    </>
  ),
  book: (
    <>
      <path d="M11.2 6C8.5 3.9 5.6 3.5 3.3 3.7Q1 3.8 1 6.3v10.4q0 2.2 2 2.3c2.9 0 5.5.3 8.2 2.1ZM12.8 6c2.7-2.1 5.6-2.5 7.9-2.3q2.3.1 2.3 2.6v10.4q0 2.2-2 2.3c-2.9 0-5.5.3-8.2 2.1Z" />
      <path fill="currentColor" d="M15.9 4.1q1.8-.7 4-.7v9l-2-1.7-2 1.7ZM4.1 9q2.3-.3 4.2.8v1.8q-2.3-1-4.2-.8Z" />
    </>
  ),
  wave: (
    <>
      <rect x="7.2" y="1.25" width="9.6" height="13.3" rx="4.8" />
      <path fill="none" stroke="currentColor" strokeWidth="2.2" d="M3.8 10a8.2 8.2 0 0 0 16.4 0M12 18.2v3.3M8.5 21.6h7" />
    </>
  ),
  sparkle: (
    <>
      <path d="M9.6 3.1c1.5 0 1.3 5 4.4 6.7 1.6.9 5.5 1.5 5.5 2.9 0 1.4-5 1.5-6.8 4.3-1.1 1.6-1.6 5.6-3.1 5.6-1.3 0-1.5-4.4-3.4-6.4C4.9 14.7.5 14.1.5 12.7c0-1.4 4.8-1.9 6.1-4.1 1.6-2.5 1.7-5.5 3-5.5Z" />
      <path fill="currentColor" d="M19 0c1.1 3.5 1.4 3.8 4.9 4.9-3.5 1.1-3.8 1.4-4.9 4.9-1.1-3.5-1.4-3.8-4.9-4.9C17.6 3.8 17.9 3.5 19 0Z" />
    </>
  ),
  db: (
    <>
      <ellipse fill="currentColor" cx="12" cy="5.3" rx="9.2" ry="3.8" />
      <path d="M2.8 8.5c4 3 14.4 3 18.4 0v3.3c0 4.9-18.4 4.9-18.4 0Zm0 6.3c4 3 14.4 3 18.4 0v3.4c0 5.1-18.4 5.1-18.4 0Z" />
    </>
  ),
};

export type RailIconName = keyof typeof symbols;

export function RailIcon({ name }: { name: RailIconName }) {
  return (
    <svg
      className="rail-symbol"
      aria-hidden="true"
      width="22"
      height="22"
      viewBox="0 0 24 24"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      {symbols[name]}
    </svg>
  );
}
