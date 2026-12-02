export function BrandMark({ className = 'w-9 h-9' }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 40" fill="none" className={className} aria-hidden="true">
      <rect width="40" height="40" rx="6" fill="#0F1115" />
      <path d="M9 12H31V16H13.5V28H9V12Z" fill="#FFFFFF" />
      <path d="M17 19H31V23H21.5V28H17V19Z" fill="#EA580C" />
      <rect x="25" y="25" width="6" height="3" fill="#FFFFFF" />
    </svg>
  );
}
