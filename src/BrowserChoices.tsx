import { BrandMark } from "./Icons";

function BrowserIcon({ edge }: { edge: boolean }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" width="26" height="26">
      {edge ? (
        <>
          <defs>
            <linearGradient id="b-sea" x1="0" y1="0" x2="1" y2=".5">
              <stop stopColor="#1857b1" />
              <stop offset=".65" stopColor="#0b72c3" />
              <stop offset="1" stopColor="#2399cd" />
            </linearGradient>
            <linearGradient id="b-foam" x1="0" y1="1" x2="1" y2="0">
              <stop stopColor="#0681d7" />
              <stop offset=".52" stopColor="#1dbecc" />
              <stop offset="1" stopColor="#48db84" />
            </linearGradient>
          </defs>
          <path
            fill="url(#b-sea)"
            d="M2 17a14 14 0 0 0 26.8 4.8c-5.6 3.6-16.4 1.5-16.4-6 0-2.9 2.8-5.1 5.9-5.1C10 6 3 11.5 2 17Z"
          />
          <path
            fill="url(#b-foam)"
            d="M2 17A14 14 0 0 1 30 15c0 6.1-7.6 6.6-10.5 4.4 6.8-6.6-11-14.6-17.5-2.4Z"
          />
        </>
      ) : (
        <>
          <circle cx="16" cy="16" r="14.5" fill="#fff" />
          <path fill="#e64439" d="M3.7 8.6a14.4 14.4 0 0 1 25.7 1.2H16a6.3 6.3 0 0 0-5.5 9.3Z" />
          <path fill="#fabe21" d="M29 9.8a14.4 14.4 0 0 1-12.9 20.6l5.5-11.5a6.3 6.3 0 0 0-5.6-9.1Z" />
          <path fill="#36a469" d="M16.1 30.4A14.4 14.4 0 0 1 3.7 8.6l6.9 10.7a6.3 6.3 0 0 0 11-.4Z" />
          <circle cx="16" cy="16" r="5.25" fill="#4386ef" />
        </>
      )}
    </svg>
  );
}

export function ConnectDrawing() {
  return (
    <svg
      className="connect-drawing"
      aria-hidden="true"
      viewBox="0 0 280 123"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <g stroke="var(--line-strong)">
        <path strokeDasharray="2 5" d="M11 61H5m265-12h-19M36 101h205" />
        <path d="M21 17v8m-4-4h8m209 64v9m-4-5h8m-59-79v7m-4-4h8" />
      </g>
      <g transform="translate(50 16) rotate(-6 60 44)">
        <rect x="5" y="5" width="116" height="80" rx="7" fill="var(--soft)" stroke="var(--line-strong)" />
        <rect width="116" height="80" rx="7" stroke="var(--mid)" fill="var(--paper)" />
        <path d="M0 17h116" stroke="var(--mid)" />
        <circle cy="8.5" cx="9" r="2" fill="var(--accent)" />
        <circle cy="8.5" cx="16" r="2" fill="var(--line-strong)" />
        <circle cy="8.5" cx="23" r="2" fill="var(--line-strong)" />
        <path d="M14 36h30m-30 9h17M14 59h86m-86 9h86" stroke="var(--line)" strokeWidth="4" />
        <path d="M80 27h21v19H80z" fill="var(--wash)" stroke="var(--accent)" />
        <circle cy="34" cx="91" r="3" stroke="var(--accent)" />
        <path d="M85 44q1-9 12 0" stroke="var(--accent)" />
      </g>
      <path
        d="M155 65c32 46 74-14 37-15-25 0-8 43 43-10"
        stroke="var(--accent)"
        strokeWidth="1.6"
        strokeDasharray="3 4"
      />
      <g transform="rotate(-11 230 32)" stroke="var(--accent)" strokeWidth="1.35">
        <path fill="var(--wash)" d="M201 27l54-14-24 42-8-18Z" />
        <path fill="var(--paper)" d="m223 37 32-24-26 28 2 14Z" />
        <path d="m223 37-3 11 8-5" />
      </g>
    </svg>
  );
}

export function BrowserChoices({
  channel,
  disabled,
  onChange,
}: {
  channel: string;
  disabled: boolean;
  onChange: (channel: string) => void;
}) {
  return (
    <div className="browser-choice" role="group" aria-label="浏览器">
      {[
        ["msedge", "Microsoft Edge"],
        ["chrome", "Google Chrome"],
      ].map(([id, name]) => (
        <button
          type="button"
          key={id}
          disabled={disabled}
          aria-pressed={channel === id}
          onClick={() => onChange(id)}
        >
          <BrowserIcon edge={id === "msedge"} />
          {name}
          <i className="radio-indicator" />
        </button>
      ))}
    </div>
  );
}

export function DisplayChoice({
  collapsed,
  disabled,
  onChange,
}: {
  collapsed: boolean;
  disabled: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="display-options" role="group" aria-label="启动时显示">
      {[false, true].map((ball) => (
        <button
          type="button"
          key={String(ball)}
          disabled={disabled}
          className="display-choice"
          aria-pressed={ball === collapsed}
          onClick={() => onChange(ball)}
        >
          <span className="mini-page" aria-hidden="true">
            <i />
            <i />
            <i />
            <span className={ball ? "form-ball" : "form-panel"}>
              <BrandMark size={ball ? 14 : 10} />
              {!ball && (
                <>
                  <b />
                  <i />
                </>
              )}
            </span>
          </span>
          <span className="row">
            {ball ? "悬浮球" : "悬浮窗"}
            <i className="radio-indicator" />
          </span>
        </button>
      ))}
    </div>
  );
}
