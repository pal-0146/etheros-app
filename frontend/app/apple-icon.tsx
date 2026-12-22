import { ImageResponse } from "next/og";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          borderRadius: 42,
          background: "linear-gradient(135deg, #312e81 0%, #4f46e5 55%, #0f172a 100%)",
        }}
      >
        <svg width="124" height="124" viewBox="0 0 64 64" fill="none">
          <polygon points="32,8 15,32 32,24" fill="#c7d2fe" />
          <polygon points="32,8 49,32 32,24" fill="#38bdf8" />
          <polygon points="15,32 32,41 32,24" fill="#a5b4fc" />
          <polygon points="49,32 32,41 32,24" fill="#6366f1" />
          <polygon points="32,56 15,35 32,44" fill="#a5b4fc" />
          <polygon points="32,56 49,35 32,44" fill="#38bdf8" />
          <circle cx="32" cy="8" r="3" fill="#f8fafc" />
          <circle cx="15" cy="32" r="2.6" fill="#38bdf8" />
          <circle cx="49" cy="32" r="2.6" fill="#38bdf8" />
          <circle cx="32" cy="56" r="3" fill="#f8fafc" />
        </svg>
      </div>
    ),
    { ...size }
  );
}
