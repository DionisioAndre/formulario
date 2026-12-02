import { cacheEncryptedFileDataUrl, getEncryptedFileDataUrl, isVaultUnlocked } from './offlineVault.ts';

let authToken: string | null = null;
const blobUrlCache = new Map<string, string>();
const dataUrlCache = new Map<string, string>();

export function setAuthToken(token: string | null) {
  authToken = token;
  if (!token) {
    for (const url of blobUrlCache.values()) {
      URL.revokeObjectURL(url);
    }
    blobUrlCache.clear();
    dataUrlCache.clear();
  }
}

export function getAuthToken(): string | null {
  return authToken;
}

export async function apiFetch<T = any>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers ?? {});
  if (!headers.has('Content-Type') && options.body && typeof options.body === 'string') {
    headers.set('Content-Type', 'application/json');
  }
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }

  const res = await fetch(path, {
    ...options,
    headers,
  });

  const text = await res.text();
  const trimmed = text.trim();
  let json: any = {};
  if (trimmed) {
    try {
      json = JSON.parse(trimmed);
    } catch {
      if (trimmed.startsWith('<')) {
        const err = new Error(
          res.ok
            ? `Resposta inválida do servidor em ${path} (HTML recebido em vez de JSON).`
            : `Erro HTTP ${res.status} ao contactar ${path}.`
        );
        (err as any).status = res.ok ? 404 : res.status;
        throw err;
      }
      json = { error: text };
    }
  }

  if (!res.ok) {
    const err = new Error(json?.error || `Erro HTTP ${res.status}`);
    (err as any).status = res.status;
    (err as any).data = json;
    throw err;
  }

  return json as T;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Falha ao ler imagem.'));
    reader.readAsDataURL(blob);
  });
}

function dataUrlToBlobUrl(dataUrl: string): string {
  const [header, b64] = dataUrl.split(',');
  const mimeMatch = header?.match(/data:([^;]+)/);
  const mime = mimeMatch ? mimeMatch[1] : 'application/octet-stream';
  const binary = atob(b64 || '');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return URL.createObjectURL(new Blob([bytes], { type: mime }));
}

export async function fetchProtectedFileBlobUrl(fileId: string): Promise<string> {
  const cached = blobUrlCache.get(fileId);
  if (cached) return cached;

  if (fileId.startsWith('offline-file-') || !navigator.onLine || !authToken) {
    const offlineDataUrl = await getEncryptedFileDataUrl(fileId);
    if (offlineDataUrl) {
      dataUrlCache.set(fileId, offlineDataUrl);
      const url = dataUrlToBlobUrl(offlineDataUrl);
      blobUrlCache.set(fileId, url);
      return url;
    }
    if (fileId.startsWith('offline-file-')) {
      throw new Error('Ficheiro local indisponível.');
    }
  }

  try {
    const headers = new Headers();
    if (authToken) {
      headers.set('Authorization', `Bearer ${authToken}`);
    }
    const res = await fetch(`/api/files/${encodeURIComponent(fileId)}`, { headers });
    if (!res.ok) {
      throw new Error('Não foi possível carregar o ficheiro.');
    }
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    blobUrlCache.set(fileId, objectUrl);

    if (isVaultUnlocked()) {
      void blobToDataUrl(blob)
        .then((dUrl) => {
          dataUrlCache.set(fileId, dUrl);
          return cacheEncryptedFileDataUrl(fileId, dUrl);
        })
        .catch(() => {});
    }
    return objectUrl;
  } catch (err) {
    const offlineDataUrl = await getEncryptedFileDataUrl(fileId);
    if (offlineDataUrl) {
      const url = dataUrlToBlobUrl(offlineDataUrl);
      blobUrlCache.set(fileId, url);
      return url;
    }
    throw err;
  }
}

export async function fetchProtectedFileDataUrl(fileId: string): Promise<string> {
  const cached = dataUrlCache.get(fileId);
  if (cached) return cached;

  if (fileId.startsWith('offline-file-') || !navigator.onLine || !authToken) {
    const offlineDataUrl = await getEncryptedFileDataUrl(fileId);
    if (offlineDataUrl) {
      dataUrlCache.set(fileId, offlineDataUrl);
      return offlineDataUrl;
    }
    if (fileId.startsWith('offline-file-')) {
      throw new Error('Imagem local indisponível.');
    }
  }

  try {
    const headers = new Headers();
    if (authToken) {
      headers.set('Authorization', `Bearer ${authToken}`);
    }
    const res = await fetch(`/api/files/${encodeURIComponent(fileId)}`, { headers });
    if (!res.ok) {
      throw new Error('Não foi possível carregar a imagem.');
    }
    const blob = await res.blob();
    const dataUrl = await blobToDataUrl(blob);
    dataUrlCache.set(fileId, dataUrl);
    if (isVaultUnlocked()) {
      void cacheEncryptedFileDataUrl(fileId, dataUrl).catch(() => {});
    }
    return dataUrl;
  } catch (err) {
    const offlineDataUrl = await getEncryptedFileDataUrl(fileId);
    if (offlineDataUrl) {
      dataUrlCache.set(fileId, offlineDataUrl);
      return offlineDataUrl;
    }
    throw err;
  }
}
