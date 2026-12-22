export function EtherosLogo({ className = "h-9 w-9" }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <defs>
        <linearGradient id="etheros-bg" x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#312E81" />
          <stop offset="55%" stopColor="#4F46E5" />
          <stop offset="100%" stopColor="#0F172A" />
        </linearGradient>
        <linearGradient id="etheros-top" x1="32" y1="10" x2="48" y2="34" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#38BDF8" />
          <stop offset="100%" stopColor="#A5B4FC" />
        </linearGradient>
        <linearGradient id="etheros-left" x1="16" y1="16" x2="32" y2="38" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#E0E7FF" />
          <stop offset="100%" stopColor="#818CF8" />
        </linearGradient>
        <linearGradient id="etheros-btm" x1="20" y1="36" x2="46" y2="54" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#C084FC" />
          <stop offset="100%" stopColor="#38BDF8" />
        </linearGradient>
      </defs>

      <rect x="2" y="2" width="60" height="60" rx="15" fill="url(#etheros-bg)" />
      <rect
        x="3"
        y="3"
        width="58"
        height="58"
        rx="14"
        stroke="#818CF8"
        strokeOpacity="0.35"
        strokeWidth="2"
      />

      <polygon points="32,10 17,32 32,25" fill="url(#etheros-left)" />
      <polygon points="32,10 47,32 32,25" fill="url(#etheros-top)" />
      <polygon points="17,32 32,40 32,25" fill="#C7D2FE" fillOpacity="0.9" />
      <polygon points="47,32 32,40 32,25" fill="#6366F1" fillOpacity="0.95" />

      <polygon points="32,54 17,35 32,43" fill="#A5B4FC" fillOpacity="0.9" />
      <polygon points="32,54 47,35 32,43" fill="url(#etheros-btm)" />

      <circle cx="32" cy="10" r="2.6" fill="#F8FAFC" />
      <circle cx="17" cy="32" r="2.3" fill="#38BDF8" />
      <circle cx="47" cy="32" r="2.3" fill="#38BDF8" />
      <circle cx="32" cy="54" r="2.6" fill="#F8FAFC" />
    </svg>
  );
}
