import { memo, useId } from "react";
import stamp from "../assets/stamp.webp";

const stampArea = { x: 26, y: 24, width: 88, height: 95 };
export const stampViewBox = `${stampArea.x} ${stampArea.y} ${stampArea.width} ${stampArea.height}`;

// 开场收拢时和信纸上的邮票共用同一圈齿孔、边框和字样。
export function StampFrame() {
  const edge = useId();
  return (
    <>
      <mask id={edge}>
        <path
          d="M14 10h112v140H14z"
          fill="white"
          stroke="black"
          strokeWidth="6.8"
          strokeLinecap="round"
          strokeDasharray=".01 8.99"
        />
      </mask>
      <g style={{ filter: "drop-shadow(1px 3px 3px #4d33262b)" }}>
        <path d="M14 10h112v140H14z" mask={`url(#${edge})`} fill="#f8efd9" />
      </g>
      <path stroke="#345d69" strokeWidth="1.2" fill="none" d="M23 21h94v117H23z" />
      <text
        x="70"
        y="132"
        fill="#284b57"
        fontSize="9.4"
        textLength="78"
        lengthAdjust="spacingAndGlyphs"
        textAnchor="middle"
        fontFamily="Yozai"
        fontWeight="bold"
        letterSpacing="1.2"
      >
        SUPER-OFFER
      </text>
    </>
  );
}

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
        <path id={`${uid}-round-type`} d="M-31 0a31 31 0 1 1 62 0" />
      </defs>
      <g transform="translate(112 2) rotate(10 70 78)">
        <StampFrame />
        <image
          className="postal-art"
          href={stamp}
          {...stampArea}
          preserveAspectRatio="xMidYMid slice"
        />
      </g>
      <g transform="translate(101 104) rotate(-13)">
        <g
          className="postal-ink"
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
      </g>
    </svg>
  );
});
