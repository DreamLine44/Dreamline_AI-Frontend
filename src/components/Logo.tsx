export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden>
      <rect width="64" height="64" rx="16" fill="var(--primary)" />
      <path d="M10 38h44" stroke="var(--accent)" strokeWidth="4" strokeLinecap="round" />
      <path d="M18 38a14 14 0 0 1 28 0" fill="none" stroke="var(--primary-ink)" strokeWidth="4" strokeLinecap="round" />
    </svg>
  );
}
