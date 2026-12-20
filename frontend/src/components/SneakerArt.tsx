// An original, simple drawing of a white canvas low-top sneaker (side view).

export default function SneakerArt({ className = '' }: { className?: string }) {
  const outline = '#292524'
  return (
    <svg
      viewBox="0 0 400 230"
      role="img"
      aria-label="Drawing of a white canvas sneaker"
      className={className}
    >
      {/* shadow */}
      <ellipse cx="205" cy="206" rx="175" ry="10" fill="#000" opacity="0.12" />

      {/* sole */}
      <path
        d="M40 166 H362 Q384 166 384 182 Q384 196 366 196 H44 Q22 196 22 181 Q22 166 40 166 Z"
        fill="#fafaf9"
        stroke={outline}
        strokeWidth="4"
        strokeLinejoin="round"
      />
      <path d="M28 182 H378" stroke="#d6d3d1" strokeWidth="4" strokeLinecap="round" />

      {/* upper */}
      <path
        d="M40 166 C33 132 37 106 54 90 C70 77 101 77 123 86 C137 92 147 96 162 91 L180 66
           C188 57 201 59 205 70 L302 116 C342 126 370 140 374 158 L374 166 Z"
        fill="#ffffff"
        stroke={outline}
        strokeWidth="4"
        strokeLinejoin="round"
      />

      {/* toe cap */}
      <path
        d="M302 166 C304 142 328 128 352 133 C367 139 373 150 374 158 L374 166 Z"
        fill="#e7e5e4"
        stroke={outline}
        strokeWidth="4"
        strokeLinejoin="round"
      />

      {/* heel tab */}
      <path
        d="M40 166 C35 140 37 114 51 95 L64 101 C53 121 52 146 57 166 Z"
        fill="#ea580c"
        stroke={outline}
        strokeWidth="4"
        strokeLinejoin="round"
      />

      {/* stitching */}
      <path d="M62 154 H296" stroke="#a8a29e" strokeWidth="2.5" strokeDasharray="7 6" fill="none" />

      {/* eyelets and laces */}
      {[
        [196, 90],
        [216, 99],
        [236, 108],
        [256, 117],
      ].map(([x, y]) => (
        <circle key={x} cx={x} cy={y} r="4.5" fill="#fafaf9" stroke={outline} strokeWidth="3" />
      ))}
      <path
        d="M196 90 L222 92 M216 99 L242 101 M236 108 L262 110 M196 90 C188 72 170 74 172 84 M196 90 C192 70 212 66 210 80"
        stroke={outline}
        strokeWidth="3"
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  )
}
