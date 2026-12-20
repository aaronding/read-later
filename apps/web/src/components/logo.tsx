/** The logo, in its dark version wherever the app's dark colors apply (see globals.css). */
export function Logo({ size = 28 }: { size?: number }) {
  return (
    <span className="logo">
      <svg
        className="logo-light"
        viewBox="0 0 512 512"
        width={size}
        height={size}
        aria-hidden="true"
        focusable="false"
      >
        <rect width="512" height="512" rx="112" fill="#2b2723" />
        <g fill="none" stroke="#ece3cf" strokeWidth="30" strokeLinecap="round">
          <path d="M160 136V378M272 154V354M328 110V390" />
          <path d="M120 218H350A44 44 0 0 1 350 306H120" strokeWidth="26" />
        </g>
        <path
          d="M216 78A12 12 0 0 1 228 90V427.7L216 413.3L204 427.7V90A12 12 0 0 1 216 78Z"
          fill="#c8412f"
          stroke="#c8412f"
          strokeWidth="6"
          strokeLinejoin="round"
        />
      </svg>
      <svg
        className="logo-dark"
        viewBox="0 0 512 512"
        width={size}
        height={size}
        aria-hidden="true"
        focusable="false"
      >
        <rect width="512" height="512" rx="112" fill="#34302b" />
        <g fill="none" stroke="#e3d8c1" strokeWidth="30" strokeLinecap="round">
          <path d="M160 136V378M272 154V354M328 110V390" />
          <path d="M120 218H350A44 44 0 0 1 350 306H120" strokeWidth="26" />
        </g>
        <path
          d="M216 78A12 12 0 0 1 228 90V427.7L216 413.3L204 427.7V90A12 12 0 0 1 216 78Z"
          fill="#e5705b"
          stroke="#e5705b"
          strokeWidth="6"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}
