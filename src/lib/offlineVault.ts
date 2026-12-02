import type {
  AuditLogRecord,
  InspectionRecord,
  NotificationRecord,
  RecordSyncState,
  SignatureRecord,
  StampRecord,
  SyncHistoryEntry,
  SyncQueueItem,
  TemplateRecord,
  UserRecord,
} from '../types/vistoria.ts';

const DB_NAME = 'sivt_offline_vault_v1';
const DB_VERSION = 1;

const STORE_AUTH = 'auth_profiles';
const STORE_KV = 'kv_encrypted';
const STORE_INSPECTIONS = 'inspections';
const STORE_FILES = 'files';
const STORE_SYNC_QUEUE = 'sync_queue';
const STORE_SYNC_HISTORY = 'sync_history';

export interface CachedUserContext {
  user: UserRecord;
  approvedSignature: { id: string; file_id: string } | null;
  activeStamp: { id: string; version: number; entity_name: string; file_id: string } | null;
}

interface EncryptedEnvelope {
  iv: string;
  ciphertext: string;
}

interface StoredAuthProfile {
  email: string;
  userId: string;
  saltB64: string;
  verifierB64: string;
  contextEnvelope: EncryptedEnvelope;
  updatedAt: string;
}

interface StoredInspectionRow {
  compositeKey: string;
  userId: string;
  inspectionId: string;
  updatedAt: string;
  envelope: EncryptedEnvelope;
}

interface StoredFileRow {
  compositeKey: string;
  userId: string;
  fileId: string;
  cachedAt: string;
  envelope: EncryptedEnvelope;
}

interface StoredQueueRow {
  id: string;
  userId: string;
  inspectionId: string;
  createdAt: string;
  envelope: EncryptedEnvelope;
}

interface StoredHistoryRow {
  id: string;
  userId: string;
  timestamp: string;
  envelope: EncryptedEnvelope;
}

interface StoredKvRow {
  compositeKey: string;
  userId: string;
  envelope: EncryptedEnvelope;
}

// Active encryption key stays strictly in JS memory for the active session
let activeVaultKey: CryptoKey | null = null;
let activeVaultUserId: string | null = null;
let activeVaultEmail: string | null = null;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function openVaultDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_AUTH)) {
        db.createObjectStore(STORE_AUTH, { keyPath: 'email' });
      }
      if (!db.objectStoreNames.contains(STORE_KV)) {
        const kv = db.createObjectStore(STORE_KV, { keyPath: 'compositeKey' });
        kv.createIndex('by_user', 'userId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_INSPECTIONS)) {
        const insp = db.createObjectStore(STORE_INSPECTIONS, { keyPath: 'compositeKey' });
        insp.createIndex('by_user', 'userId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_FILES)) {
        const files = db.createObjectStore(STORE_FILES, { keyPath: 'compositeKey' });
        files.createIndex('by_user', 'userId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_SYNC_QUEUE)) {
        const q = db.createObjectStore(STORE_SYNC_QUEUE, { keyPath: 'id' });
        q.createIndex('by_user', 'userId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_SYNC_HISTORY)) {
        const h = db.createObjectStore(STORE_SYNC_HISTORY, { keyPath: 'id' });
        h.createIndex('by_user', 'userId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Erro ao abrir cofre local encriptado.'));
  });
}

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Erro na operação IndexedDB.'));
  });
}

function idbTxDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Erro na transacção IndexedDB.'));
    tx.onabort = () => reject(tx.error || new Error('Transacção IndexedDB abortada.'));
  });
}

async function deriveKeyAndVerifier(
  password: string,
  saltBytes: Uint8Array
): Promise<{ aesKey: CryptoKey; verifierB64: string }> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, [
    'deriveKey',
    'deriveBits',
  ]);

  const aesKey = await crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: toArrayBuffer(saltBytes),
      iterations: 100000,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );

  // Separate domain-separated salt for login verifier hash so verifier never exposes the AES key
  const verifierSaltBuf = await crypto.subtle.digest(
    'SHA-256',
    toArrayBuffer(new Uint8Array([...saltBytes, ...enc.encode(':sivt-verifier')]))
  );
  const verifierBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: verifierSaltBuf,
      iterations: 100000,
      hash: 'SHA-256',
    },
    baseKey,
    256
  );

  return {
    aesKey,
    verifierB64: bytesToBase64(new Uint8Array(verifierBits)),
  };
}

async function encryptJson(payload: unknown, key?: CryptoKey): Promise<EncryptedEnvelope> {
  const useKey = key ?? activeVaultKey;
  if (!useKey) {
    throw new Error('Cofre encriptado bloqueado. Inicie sessão para desbloquear.');
  }
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(JSON.stringify(payload));
  const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: toArrayBuffer(iv) }, useKey, encoded);
  return {
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(cipherBuf)),
  };
}

async function decryptJson<T>(envelope: EncryptedEnvelope, key?: CryptoKey): Promise<T> {
  const useKey = key ?? activeVaultKey;
  if (!useKey) {
    throw new Error('Cofre encriptado bloqueado.');
  }
  const iv = base64ToBytes(envelope.iv);
  const cipherBytes = base64ToBytes(envelope.ciphertext);
  const plainBuf = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    useKey,
    toArrayBuffer(cipherBytes)
  );
  const text = new TextDecoder().decode(plainBuf);
  return JSON.parse(text) as T;
}

export function isVaultUnlocked(): boolean {
  return activeVaultKey !== null && activeVaultUserId !== null;
}

export function getActiveVaultUserId(): string | null {
  return activeVaultUserId;
}

export function getActiveVaultEmail(): string | null {
  return activeVaultEmail;
}

export function clearActiveVaultSession(): void {
  activeVaultKey = null;
  activeVaultUserId = null;
  activeVaultEmail = null;
}

export async function registerOnlineSessionVault(
  email: string,
  password: string,
  context: CachedUserContext
): Promise<void> {
  const normalizedEmail = email.trim().toLowerCase();
  const db = await openVaultDb();
  const existing = await idbReq<StoredAuthProfile | undefined>(
    db.transaction(STORE_AUTH, 'readonly').objectStore(STORE_AUTH).get(normalizedEmail)
  );

  // Reuse salt if same user/email so previously encrypted offline records remain readable!
  const saltBytes = existing?.saltB64 && existing.userId === context.user.id
    ? base64ToBytes(existing.saltB64)
    : crypto.getRandomValues(new Uint8Array(16));

  const { aesKey, verifierB64 } = await deriveKeyAndVerifier(password, saltBytes);
  const contextEnvelope = await encryptJson(context, aesKey);

  const profile: StoredAuthProfile = {
    email: normalizedEmail,
    userId: context.user.id,
    saltB64: bytesToBase64(saltBytes),
    verifierB64,
    contextEnvelope,
    updatedAt: new Date().toISOString(),
  };

  const tx = db.transaction(STORE_AUTH, 'readwrite');
  tx.objectStore(STORE_AUTH).put(profile);
  await idbTxDone(tx);

  activeVaultKey = aesKey;
  activeVaultUserId = context.user.id;
  activeVaultEmail = normalizedEmail;
}

export async function updateCachedUserContext(context: CachedUserContext): Promise<void> {
  if (!activeVaultKey || !activeVaultEmail) return;
  const db = await openVaultDb();
  const existing = await idbReq<StoredAuthProfile | undefined>(
    db.transaction(STORE_AUTH, 'readonly').objectStore(STORE_AUTH).get(activeVaultEmail)
  );
  if (!existing) return;
  const contextEnvelope = await encryptJson(context, activeVaultKey);
  const tx = db.transaction(STORE_AUTH, 'readwrite');
  tx.objectStore(STORE_AUTH).put({
    ...existing,
    contextEnvelope,
    updatedAt: new Date().toISOString(),
  });
  await idbTxDone(tx);
}

export async function unlockOfflineVault(email: string, password: string): Promise<CachedUserContext> {
  const normalizedEmail = email.trim().toLowerCase();
  const db = await openVaultDb();
  const profile = await idbReq<StoredAuthProfile | undefined>(
    db.transaction(STORE_AUTH, 'readonly').objectStore(STORE_AUTH).get(normalizedEmail)
  );
  if (!profile) {
    throw new Error(
      'Sem ligação à internet e sem sessão offline encriptada para este utilizador neste dispositivo. É necessário autenticar-se online pelo menos uma vez.'
    );
  }

  const saltBytes = base64ToBytes(profile.saltB64);
  const { aesKey, verifierB64 } = await deriveKeyAndVerifier(password, saltBytes);
  if (verifierB64 !== profile.verifierB64) {
    throw new Error('Credenciais inválidas para desbloquear o cofre local offline.');
  }

  const context = await decryptJson<CachedUserContext>(profile.contextEnvelope, aesKey);
  if (context.user.status !== 'active') {
    throw new Error('Conta suspensa ou desactivada.');
  }

  activeVaultKey = aesKey;
  activeVaultUserId = profile.userId;
  activeVaultEmail = normalizedEmail;
  return context;
}

export async function hasOfflineProfileForEmail(email: string): Promise<boolean> {
  try {
    const db = await openVaultDb();
    const profile = await idbReq<StoredAuthProfile | undefined>(
      db.transaction(STORE_AUTH, 'readonly').objectStore(STORE_AUTH).get(email.trim().toLowerCase())
    );
    return Boolean(profile);
  } catch {
    return false;
  }
}

async function setEncryptedKv(name: string, value: unknown): Promise<void> {
  if (!activeVaultKey || !activeVaultUserId) return;
  const db = await openVaultDb();
  const envelope = await encryptJson(value);
  const row: StoredKvRow = {
    compositeKey: `${activeVaultUserId}:${name}`,
    userId: activeVaultUserId,
    envelope,
  };
  const tx = db.transaction(STORE_KV, 'readwrite');
  tx.objectStore(STORE_KV).put(row);
  await idbTxDone(tx);
}

async function getEncryptedKv<T>(name: string): Promise<T | null> {
  if (!activeVaultKey || !activeVaultUserId) return null;
  const db = await openVaultDb();
  const row = await idbReq<StoredKvRow | undefined>(
    db.transaction(STORE_KV, 'readonly').objectStore(STORE_KV).get(`${activeVaultUserId}:${name}`)
  );
  if (!row) return null;
  try {
    return await decryptJson<T>(row.envelope);
  } catch {
    return null;
  }
}

export async function cacheTemplates(templates: TemplateRecord[]): Promise<void> {
  await setEncryptedKv('templates', templates);
}

export async function getCachedTemplates(): Promise<TemplateRecord[]> {
  return (await getEncryptedKv<TemplateRecord[]>('templates')) ?? [];
}

export async function cacheUsersDirectory(users: { id: string; full_name: string; role: string }[]): Promise<void> {
  await setEncryptedKv('users_dir', users);
}

export async function getCachedUsersDirectory(): Promise<{ id: string; full_name: string; role: string }[]> {
  return (await getEncryptedKv<{ id: string; full_name: string; role: string }[]>('users_dir')) ?? [];
}

export async function cacheStats(stats: any): Promise<void> {
  await setEncryptedKv('stats', stats);
}

export async function getCachedStats(): Promise<any> {
  return await getEncryptedKv<any>('stats');
}

export async function cacheNotifications(notifications: NotificationRecord[]): Promise<void> {
  await setEncryptedKv('notifications', notifications);
}

export async function getCachedNotifications(): Promise<NotificationRecord[]> {
  return (await getEncryptedKv<NotificationRecord[]>('notifications')) ?? [];
}

export async function cacheAuditLogs(logs: AuditLogRecord[]): Promise<void> {
  await setEncryptedKv('audit_logs', logs);
}

export async function getCachedAuditLogs(): Promise<AuditLogRecord[]> {
  return (await getEncryptedKv<AuditLogRecord[]>('audit_logs')) ?? [];
}

export async function getLastSyncTimestamp(): Promise<string | null> {
  return await getEncryptedKv<string>('last_sync_at');
}

export async function setLastSyncTimestamp(iso: string): Promise<void> {
  await setEncryptedKv('last_sync_at', iso);
}

export async function saveEncryptedInspection(inspection: InspectionRecord): Promise<void> {
  if (!activeVaultKey || !activeVaultUserId) return;
  const db = await openVaultDb();
  const envelope = await encryptJson(inspection);
  const row: StoredInspectionRow = {
    compositeKey: `${activeVaultUserId}:${inspection.id}`,
    userId: activeVaultUserId,
    inspectionId: inspection.id,
    updatedAt: inspection.updated_at,
    envelope,
  };
  const tx = db.transaction(STORE_INSPECTIONS, 'readwrite');
  tx.objectStore(STORE_INSPECTIONS).put(row);
  await idbTxDone(tx);
}

export async function saveEncryptedInspectionsBatch(
  serverInspections: InspectionRecord[],
  pendingInspectionIds: Set<string>
): Promise<void> {
  if (!activeVaultKey || !activeVaultUserId) return;
  const db = await openVaultDb();
  const existingMap = new Map<string, InspectionRecord>();
  const existingList = await getAllEncryptedInspections();
  for (const item of existingList) {
    existingMap.set(item.id, item);
  }

  const envelopes: StoredInspectionRow[] = [];
  for (const srv of serverInspections) {
    // CRITICAL INTEGRITY RULE: never overwrite local pending/conflict/error edits with server copy silently
    if (pendingInspectionIds.has(srv.id) && existingMap.has(srv.id)) {
      const local = existingMap.get(srv.id)!;
      // Refresh conflict metadata if server moved ahead
      if (srv.updated_at > (local._serverUpdatedAt || local.updated_at)) {
        const updatedLocal: InspectionRecord = {
          ...local,
          _conflictServerInspection: srv,
        };
        envelopes.push({
          compositeKey: `${activeVaultUserId}:${srv.id}`,
          userId: activeVaultUserId,
          inspectionId: srv.id,
          updatedAt: updatedLocal.updated_at,
          envelope: await encryptJson(updatedLocal),
        });
      }
      continue;
    }

    const syncedRecord: InspectionRecord = {
      ...srv,
      _syncState: 'synced',
      _serverUpdatedAt: srv.updated_at,
      _syncError: null,
      _conflictServerInspection: null,
    };
    envelopes.push({
      compositeKey: `${activeVaultUserId}:${srv.id}`,
      userId: activeVaultUserId,
      inspectionId: srv.id,
      updatedAt: srv.updated_at,
      envelope: await encryptJson(syncedRecord),
    });
  }

  const tx = db.transaction(STORE_INSPECTIONS, 'readwrite');
  const store = tx.objectStore(STORE_INSPECTIONS);
  for (const row of envelopes) {
    store.put(row);
  }
  await idbTxDone(tx);
}

export async function getEncryptedInspection(inspectionId: string): Promise<InspectionRecord | null> {
  if (!activeVaultKey || !activeVaultUserId) return null;
  const db = await openVaultDb();
  const row = await idbReq<StoredInspectionRow | undefined>(
    db
      .transaction(STORE_INSPECTIONS, 'readonly')
      .objectStore(STORE_INSPECTIONS)
      .get(`${activeVaultUserId}:${inspectionId}`)
  );
  if (!row) return null;
  try {
    return await decryptJson<InspectionRecord>(row.envelope);
  } catch {
    return null;
  }
}

export async function getAllEncryptedInspections(): Promise<InspectionRecord[]> {
  if (!activeVaultKey || !activeVaultUserId) return [];
  const db = await openVaultDb();
  const index = db.transaction(STORE_INSPECTIONS, 'readonly').objectStore(STORE_INSPECTIONS).index('by_user');
  const rows = await idbReq<StoredInspectionRow[]>(index.getAll(activeVaultUserId));
  const out: InspectionRecord[] = [];
  for (const row of rows) {
    try {
      out.push(await decryptJson<InspectionRecord>(row.envelope));
    } catch {
      // Ignore unreadable entry
    }
  }
  out.sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));
  return out;
}

export async function deleteEncryptedInspection(inspectionId: string): Promise<void> {
  if (!activeVaultUserId) return;
  const db = await openVaultDb();
  const tx = db.transaction(STORE_INSPECTIONS, 'readwrite');
  tx.objectStore(STORE_INSPECTIONS).delete(`${activeVaultUserId}:${inspectionId}`);
  await idbTxDone(tx);
}

export async function cacheEncryptedFileDataUrl(fileId: string, dataUrl: string): Promise<void> {
  if (!activeVaultKey || !activeVaultUserId) return;
  const db = await openVaultDb();
  const now = new Date().toISOString();
  const envelope = await encryptJson({ dataUrl, cachedAt: now });
  const row: StoredFileRow = {
    compositeKey: `${activeVaultUserId}:${fileId}`,
    userId: activeVaultUserId,
    fileId,
    cachedAt: now,
    envelope,
  };
  const tx = db.transaction(STORE_FILES, 'readwrite');
  tx.objectStore(STORE_FILES).put(row);
  await idbTxDone(tx);
}

export async function getEncryptedFileDataUrl(fileId: string): Promise<string | null> {
  if (!activeVaultKey || !activeVaultUserId) return null;
  const db = await openVaultDb();
  const row = await idbReq<StoredFileRow | undefined>(
    db.transaction(STORE_FILES, 'readonly').objectStore(STORE_FILES).get(`${activeVaultUserId}:${fileId}`)
  );
  if (!row) return null;
  try {
    const parsed = await decryptJson<{ dataUrl: string }>(row.envelope);
    return parsed.dataUrl;
  } catch {
    return null;
  }
}

export async function saveSyncQueueItem(item: SyncQueueItem): Promise<void> {
  if (!activeVaultKey || !activeVaultUserId) return;
  const db = await openVaultDb();
  const envelope = await encryptJson(item);
  const row: StoredQueueRow = {
    id: item.id,
    userId: activeVaultUserId,
    inspectionId: item.inspectionId,
    createdAt: item.createdAt,
    envelope,
  };
  const tx = db.transaction(STORE_SYNC_QUEUE, 'readwrite');
  tx.objectStore(STORE_SYNC_QUEUE).put(row);
  await idbTxDone(tx);
}

export async function getSyncQueueItems(): Promise<SyncQueueItem[]> {
  if (!activeVaultKey || !activeVaultUserId) return [];
  const db = await openVaultDb();
  const index = db.transaction(STORE_SYNC_QUEUE, 'readonly').objectStore(STORE_SYNC_QUEUE).index('by_user');
  const rows = await idbReq<StoredQueueRow[]>(index.getAll(activeVaultUserId));
  const out: SyncQueueItem[] = [];
  for (const row of rows) {
    try {
      out.push(await decryptJson<SyncQueueItem>(row.envelope));
    } catch {
      // Ignore
    }
  }
  out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return out;
}

export async function deleteSyncQueueItem(id: string): Promise<void> {
  const db = await openVaultDb();
  const tx = db.transaction(STORE_SYNC_QUEUE, 'readwrite');
  tx.objectStore(STORE_SYNC_QUEUE).delete(id);
  await idbTxDone(tx);
}

export async function appendSyncHistoryEntry(entry: Omit<SyncHistoryEntry, 'id' | 'userId' | 'timestamp'>): Promise<void> {
  if (!activeVaultKey || !activeVaultUserId) return;
  const fullEntry: SyncHistoryEntry = {
    id: crypto.randomUUID(),
    userId: activeVaultUserId,
    timestamp: new Date().toISOString(),
    ...entry,
  };
  const db = await openVaultDb();
  const envelope = await encryptJson(fullEntry);
  const row: StoredHistoryRow = {
    id: fullEntry.id,
    userId: activeVaultUserId,
    timestamp: fullEntry.timestamp,
    envelope,
  };
  const tx = db.transaction(STORE_SYNC_HISTORY, 'readwrite');
  tx.objectStore(STORE_SYNC_HISTORY).put(row);
  await idbTxDone(tx);
}

export async function getSyncHistoryEntries(limit = 50): Promise<SyncHistoryEntry[]> {
  if (!activeVaultKey || !activeVaultUserId) return [];
  const db = await openVaultDb();
  const index = db.transaction(STORE_SYNC_HISTORY, 'readonly').objectStore(STORE_SYNC_HISTORY).index('by_user');
  const rows = await idbReq<StoredHistoryRow[]>(index.getAll(activeVaultUserId));
  const out: SyncHistoryEntry[] = [];
  for (const row of rows) {
    try {
      out.push(await decryptJson<SyncHistoryEntry>(row.envelope));
    } catch {
      // Ignore
    }
  }
  out.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  return out.slice(0, limit);
}

export async function updateLocalInspectionSyncState(
  inspectionId: string,
  syncState: RecordSyncState,
  syncError: string | null = null,
  conflictServerInspection: InspectionRecord | null = null
): Promise<void> {
  const local = await getEncryptedInspection(inspectionId);
  if (!local) return;
  await saveEncryptedInspection({
    ...local,
    _syncState: syncState,
    _syncError: syncError,
    _conflictServerInspection: conflictServerInspection ?? local._conflictServerInspection ?? null,
  });
}

export async function cacheSignatures(signatures: SignatureRecord[]): Promise<void> {
  await setEncryptedKv('signatures', signatures);
}

export async function getCachedSignatures(): Promise<SignatureRecord[]> {
  return (await getEncryptedKv<SignatureRecord[]>('signatures')) ?? [];
}

export async function cacheStamps(stamps: StampRecord[]): Promise<void> {
  await setEncryptedKv('stamps', stamps);
}

export async function getCachedStamps(): Promise<StampRecord[]> {
  return (await getEncryptedKv<StampRecord[]>('stamps')) ?? [];
}

export async function cacheUsersList(users: UserRecord[]): Promise<void> {
  await setEncryptedKv('users_full', users);
}

export async function getCachedUsersList(): Promise<UserRecord[]> {
  return (await getEncryptedKv<UserRecord[]>('users_full')) ?? [];
}
