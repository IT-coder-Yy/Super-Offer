import { memo, useId } from "react";

export const Postmark = memo(function Postmark({ date }: { date: string }) {
  const uid = useId();
  return (
    <svg className="postal" aria-hidden="true" viewBox="0 0 270 170" fill="none">
      <defs>
        <filter id={`${uid}-press`} x="-8%" y="-8%" width="116%" height="116%">
          <feTurbulence type="fractalNoise" baseFrequency=".75" numOctaves="2" result="n" />
          <feColorMatrix
            type="matrix"
            values="0 0 0 0 1 0 0 0 0 .99 0 0 0 0 .87 .52 0 0 0 -.13"
            in="n"
            result="n2"
          />
          <feBlend mode="screen" in="SourceGraphic" in2="n2" result="grain" />
          <feComposite in="grain" in2="SourceGraphic" operator="in" />
        </filter>
        <clipPath id={`${uid}-print`}>
          <rect x="26" y="24" width="88" height="95" />
        </clipPath>
        <path id={`${uid}-round-type`} d="M-31 0a31 31 0 1 1 62 0" />
      </defs>
      <g transform="translate(112 2) rotate(10 70 78)">
        <path
          d="M14 10h112v140H14z"
          stroke="#d6ccb9"
          strokeWidth="1"
          fill="#f8efd9"
          style={{ filter: "drop-shadow(1px 3px 2px #4d33261b)" }}
        />
        <path
          d="M14 10h112v140H14z"
          stroke="#fffcf5"
          strokeWidth="8"
          strokeLinecap="round"
          strokeDasharray=".01 9"
        />
        <g filter={`url(#${uid}-press)`}>
          <path stroke="#345d69" strokeWidth="1.2" d="M23 21h94v117H23z" />
          <g clipPath={`url(#${uid}-print)`}>
            <path d="M26 24h88v95H26z" fill="#f6d09b" />
            <circle cx="85" cy="56" r="22" fill="#e85225" />
            <path d="M25 75 63 45l11 13 6-2 19 19 16-9v55H25Z" fill="#ef945e" />
            <path d="m20 99 13-27 13 5 11-21 4 3 10-15 16 26 6-4 8 12 13-5 7 30Z" fill="#42788a" />
            <path d="m39 81 17-26 5 3 10-15 16 27-11-8-3 1-4-11-8 16-3-6-5 16 1-13Z" fill="#fcf2ce" />
            <path d="M20 91q17-13 39-8 30 8 58-6l-1 49H16Z" fill="#143f58" />
            <path d="M20 104q6-10 37-12 34 1 59-6l2 34H21Z" fill="#548690" />
            <path d="M54 95q28-6 48-3l-21 4 13 2-23 2 8 2-35 4 13-5-5-1 21-4Z" fill="#f4dda6" />
            <g fill="#153c4b">
              {Array.from({ length: 12 }, (_, i) => (
                <path
                  key={i}
                  transform={`translate(${32 + 6.5 * i} ${120 - ((i * 7) % 11)}) scale(${0.42 + 0.32 * Math.cos(i)})`}
                  d="M0 0h26l-7-13h4l-8-12h4l-6-16-7 16h4L1-13h5Z"
                />
              ))}
              <path d="m20 101 56 12 39-12v21H22Z" />
            </g>
            <g fill="none" stroke="#183e4c" strokeWidth="1.4">
              <path d="M36 46q4 0 7 3 2-5 6-6m0-7q3 0 5 2 1-3 5-4" />
            </g>
          </g>
          <text
            x="70"
            y="132"
            fill="#284b57"
            fontSize="9.8"
            textAnchor="middle"
            fontFamily="Yozai"
            fontWeight="bold"
            letterSpacing="1.2"
          >
            SUPER-OFFER
          </text>
        </g>
      </g>
      <g
        transform="translate(101 104) rotate(-13)"
        stroke="#a14128"
        opacity=".79"
        filter={`url(#${uid}-press)`}
      >
        <circle r="42" strokeWidth="1.6" />
        <circle r="38.8" strokeWidth=".65" />
        <circle r="27" strokeWidth=".9" />
        <text
          fontFamily="Yozai"
          fontSize="9.5"
          fontWeight="bold"
          letterSpacing="1.6"
          stroke="none"
          fill="#a14128"
          textAnchor="middle"
        >
          <textPath href={`#${uid}-round-type`} startOffset="50%">
            SUPER · OFFER
          </textPath>
        </text>
        <path d="M-26-10h52m-52 20h52M-6-15h12m-12 30h12" strokeWidth="1.3" />
        <text
          fontFamily="Yozai"
          fontSize="10"
          fontWeight="bold"
          stroke="none"
          fill="#a14128"
          textAnchor="middle"
          y="3.6"
        >
          {date.replaceAll("-", ".")}
        </text>
        <path
          d="M-14 30q14 7 28 0M-72-22q16-5 36 2m-41 4q17-6 38 2m-45 5q23-8 43 2m-48 6q23-8 47 1m-53 7q23-8 54 0"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
      </g>
    </svg>
  );
});
