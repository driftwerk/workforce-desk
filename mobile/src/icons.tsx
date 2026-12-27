const PATHS = {
  add: "M12 5v14M5 12h14",
  photos: "M4 5h16v14H4zM4 16l4.5-4.5 4 4 2.5-2.5 5 5M15.5 9.5v.01",
  camera: "M4 8h3.5L9 5.5h6L16.5 8H20v11H4zM12 16.5a3.25 3.25 0 1 0 0-6.5 3.25 3.25 0 0 0 0 6.5",
  file: "M6 3h8l4 4v14H6zM14 3v4h4",
  paste: "M8 5H5.5v16h13V5H16M8 3.5h8v3H8z",
  back: "m14.5 5-7 7 7 7",
  settings: "M4 7h10M18 7h2M4 17h2M10 17h10M16 4.8v4.4M8 14.8v4.4",
  needs: "M6 10a6 6 0 1 1 12 0c0 5 2 6 2 6H4s2-1 2-6M10 19.5a2 2 0 0 0 4 0",
  sessions: "M4 5h16v14H4zM7.5 9.5l2.5 2.5-2.5 2.5M12.5 15H16",
  chat: "M4.5 5h15v11h-8l-4 3.5V16h-3z",
  agents: "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7M2.5 19.5c0-3.5 3-5.5 6.5-5.5s6.5 2 6.5 5.5M15.5 4.5a3.5 3.5 0 0 1 0 6M18 14.5c2 .8 3.5 2.5 3.5 5",
  computer: "M5 5h14v10H5zM2.5 19h19",
  workspace: "M4 20V6l8-3v17M12 9h8v11M2.5 20h19M8 8.5v.01M8 12v.01M8 15.5v.01M16 12.5v.01M16 16v.01",
  send: "M12 19V5M6 11l6-6 6 6",
  stop: "M7 7h10v10H7z",
  play: "M8 5.5v13L18.5 12z",
  next: "m9.5 5 7 7-7 7",
  voice: "M9 6a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0zM5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3",
  muted: "M9 9v2a3 3 0 0 0 5.1 2.1M15 9.3V6a3 3 0 0 0-5.7-1.3M16.9 15.9A6.5 6.5 0 0 1 5.5 11.5M18.5 11.5c0 .8-.1 1.6-.4 2.3M12 18v3M4 4l16 16",
  down: "m5 9.5 7 7 7-7",
  close: "M6 6l12 12M18 6 6 18",
  licences: "M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6",
  phone: "M8 3h8v18H8zM11 18h2",
  check: "m5 12.5 4.5 4.5L19 7.5",
  threads: "M3.5 4.5h12v8.5h-6L6 16v-3H3.5zM15.5 8.5h5V17H18v2.5L15 17h-4.5v-1.5",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14M20.5 20.5 16 16",
  up: "m5 14.5 7-7 7 7",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 22 }: { name: IconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
