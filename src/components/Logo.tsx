export function Logo({ size = 28 }: { size?: number }) {
  return (
    <img
      className="brand-mark"
      src="/pwa-icon-192.png"
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
    />
  );
}
