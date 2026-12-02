import { useEffect, useState } from 'react';
import { ImageOff } from 'lucide-react';
import { fetchProtectedFileBlobUrl } from '../lib/api.ts';

interface AuthImageProps {
  fileId: string | null | undefined;
  alt: string;
  className?: string;
  fallbackText?: string;
}

export function AuthImage({ fileId, alt, className = '', fallbackText }: AuthImageProps) {
  const [src, setSrc] = useState<string | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    setError(false);
    setSrc(null);
    if (!fileId) return;

    fetchProtectedFileBlobUrl(fileId)
      .then((url) => {
        if (active) setSrc(url);
      })
      .catch(() => {
        if (active) setError(true);
      });

    return () => {
      active = false;
    };
  }, [fileId]);

  if (!fileId || error) {
    return (
      <div
        className={`flex flex-col items-center justify-center bg-neutral-100 text-neutral-400 border border-neutral-200 ${className}`}
      >
        <ImageOff className="w-5 h-5 mb-1" />
        {fallbackText && <span className="text-xs px-2 text-center">{fallbackText}</span>}
      </div>
    );
  }

  if (!src) {
    return <div className={`animate-pulse bg-neutral-100 border border-neutral-200 ${className}`} />;
  }

  return <img src={src} alt={alt} referrerPolicy="no-referrer" className={className} />;
}
