import { apiFetch, getAuthToken } from './api.ts';
import {
  appendSyncHistoryEntry,
  cacheEncryptedFileDataUrl,
  deleteSyncQueueItem,
  getActiveVaultUserId,
  getAllEncryptedInspections,
  getEncryptedFileDataUrl,
  getEncryptedInspection,
  getSyncHistoryEntries,
  getSyncQueueItems,
  isVaultUnlocked,
  saveEncryptedInspection,
  saveSyncQueueItem,
  setLastSyncTimestamp,
  updateLocalInspectionSyncState,
} from './offlineVault.ts';
import type {
  InspectionFormData,
  InspectionRecord,
  PhotoCategory,
  SyncEngineVisualStatus,
  SyncHistoryEntry,
  SyncQueueItem,
} from '../types/vistoria.ts';

export interface SyncEngineSnapshot {
  connectivity: 'online' | 'offline';
  visualStatus: SyncEngineVisualStatus;
  isSyncing: boolean;
  pendingCount: number;
  errorCount: number;
  conflictCount: number;
  lastSyncAt: string | null;
  lastError: string | null;
  needsReauthForSync: boolean;
  queue: SyncQueueItem[];
  history: SyncHistoryEntry[];
}

type Listener = (snapshot: SyncEngineSnapshot) => void;
type InspectionsChangedListener = (updatedInspection?: InspectionRecord) => void;

const listeners = new Set<Listener>();
const inspectionChangedListeners = new Set<InspectionsChangedListener>();

let state: SyncEngineSnapshot = {
  connectivity: typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'online',
  visualStatus: typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'online',
  isSyncing: false,
  pendingCount: 0,
  errorCount: 0,
  conflictCount: 0,
  lastSyncAt: null,
  lastError: null,
  needsReauthForSync: false,
  queue: [],
  history: [],
};

let initialized = false;
let syncPromise: Promise<void> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let periodicTimer: ReturnType<typeof setInterval> | null = null;

function computeVisualStatus(s: Omit<SyncEngineSnapshot, 'visualStatus'>): SyncEngineVisualStatus {
  if (s.connectivity === 'offline') return 'offline';
  if (s.isSyncing) return 'syncing';
  if (s.errorCount > 0 || s.conflictCount > 0) return 'error';
  if (s.pendingCount > 0) return 'pending';
  if (s.lastSyncAt) return 'synced';
  return 'online';
}

function emit() {
  state = {
    ...state,
    visualStatus: computeVisualStatus(state),
  };
  for (const fn of listeners) {
    fn(state);
  }
}

function emitInspectionChanged(insp?: InspectionRecord) {
  for (const fn of inspectionChangedListeners) {
    fn(insp);
  }
}

export function subscribeSyncState(fn: Listener): () => void {
  listeners.add(fn);
  fn(state);
  return () => listeners.delete(fn);
}

export function subscribeInspectionUpdates(fn: InspectionsChangedListener): () => void {
  inspectionChangedListeners.add(fn);
  return () => inspectionChangedListeners.delete(fn);
}

export function getSyncSnapshot(): SyncEngineSnapshot {
  return state;
}

export async function refreshQueueSnapshot(): Promise<void> {
  if (!isVaultUnlocked()) {
    state = {
      ...state,
      pendingCount: 0,
      errorCount: 0,
      conflictCount: 0,
      queue: [],
      history: [],
      needsReauthForSync: false,
    };
    emit();
    return;
  }

  const [queue, history] = await Promise.all([getSyncQueueItems(), getSyncHistoryEntries(60)]);
  const pendingCount = queue.length;
  const conflictCount = queue.filter((q) => q.status === 'conflict').length;
  const errorCount = queue.filter((q) => q.status === 'error').length;
  const lastErrItem = [...queue].reverse().find((q) => q.lastError);
  const needsReauthForSync = state.connectivity === 'online' && !getAuthToken() && pendingCount > 0;

  state = {
    ...state,
    pendingCount,
    errorCount,
    conflictCount,
    lastError: lastErrItem?.lastError ?? (errorCount === 0 && conflictCount === 0 ? null : state.lastError),
    needsReauthForSync,
    queue,
    history,
  };
  emit();
}

export async function checkServerConnectivity(): Promise<boolean> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    state = { ...state, connectivity: 'offline' };
    emit();
    return false;
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);
    const res = await fetch('/api/health', {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    clearTimeout(timeout);
    const ok = res.ok;
    state = {
      ...state,
      connectivity: ok ? 'online' : 'offline',
      needsReauthForSync: ok && !getAuthToken() && state.pendingCount > 0,
    };
    emit();
    return ok;
  } catch {
    state = { ...state, connectivity: 'offline' };
    emit();
    return false;
  }
}

export function initSyncEngine(): void {
  if (initialized) return;
  initialized = true;

  const onOnline = async () => {
    const reachable = await checkServerConnectivity();
    if (reachable) {
      await refreshQueueSnapshot();
      void runSyncCycle();
    }
  };

  const onOffline = () => {
    state = {
      ...state,
      connectivity: 'offline',
      isSyncing: false,
      needsReauthForSync: false,
    };
    emit();
  };

  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);

  periodicTimer = setInterval(async () => {
    if (!isVaultUnlocked()) return;
    const reachable = await checkServerConnectivity();
    if (reachable && state.pendingCount > 0 && getAuthToken()) {
      void runSyncCycle();
    }
  }, 15000);
}

export function stopSyncEngine(): void {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  if (periodicTimer) {
    clearInterval(periodicTimer);
    periodicTimer = null;
  }
}

function isNetworkFailure(err: any): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return true;
  if (!err) return false;
  if (err.name === 'TypeError' || err.name === 'AbortError') return true;
  const status = err.status;
  return status === undefined || status === 0 || status >= 502;
}

async function reportServerSyncLog(
  action: 'SYNC_COMPLETED' | 'SYNC_CONFLICT_DETECTED' | 'SYNC_CONFLICT_RESOLVED' | 'SYNC_FAILED',
  inspectionId: string | undefined,
  details: string
) {
  if (!getAuthToken()) return;
  try {
    await apiFetch('/api/sync/log', {
      method: 'POST',
      body: JSON.stringify({ action, inspectionId, details }),
    });
  } catch {
    // Non-blocking audit telemetry
  }
}

export async function enqueueCreateInspection(inspection: InspectionRecord): Promise<void> {
  const userId = getActiveVaultUserId();
  if (!userId) return;
  const now = new Date().toISOString();

  await saveEncryptedInspection({
    ...inspection,
    _syncState: 'pending',
    _localUpdatedAt: now,
  });

  const item: SyncQueueItem = {
    id: crypto.randomUUID(),
    userId,
    inspectionId: inspection.id,
    mutationType: 'create_inspection',
    payload: {
      clientId: inspection.id,
      templateId: inspection.template_id,
      data: inspection.data,
      status: inspection.status,
    },
    baseUpdatedAt: null,
    baseVersion: null,
    status: 'pending',
    attempts: 0,
    lastError: null,
    createdAt: now,
    updatedAt: now,
  };
  await saveSyncQueueItem(item);
  await appendSyncHistoryEntry({
    action: 'OFFLINE_QUEUED',
    inspectionId: inspection.id,
    inspectionNumber: inspection.inspection_number,
    details: `Nova ficha criada offline (${inspection.inspection_number}) — aguarda sincronização.`,
  });
  await refreshQueueSnapshot();
}

export async function enqueueInspectionUpdate(
  inspection: InspectionRecord,
  patch: {
    data: InspectionFormData;
    status?: string;
    signatureId?: string | null;
    manualSignatureDataUrl?: string | null;
  },
  description = 'Alterações de rascunho guardadas localmente'
): Promise<InspectionRecord> {
  const userId = getActiveVaultUserId();
  const now = new Date().toISOString();

  const updatedLocal: InspectionRecord = {
    ...inspection,
    condominium: patch.data.sec1?.condominium || inspection.condominium,
    house_number: String(patch.data.sec1?.houseNumber ?? '').trim(),
    street: String(patch.data.sec1?.street ?? '').trim(),
    inspection_date: patch.data.sec1?.inspectionDate || inspection.inspection_date,
    status: (patch.status as any) || inspection.status,
    data: patch.data,
    updated_at: now,
    _syncState: 'pending',
    _localUpdatedAt: now,
    _serverUpdatedAt: inspection._serverUpdatedAt ?? inspection.updated_at,
  };

  await saveEncryptedInspection(updatedLocal);

  if (userId) {
    const queue = await getSyncQueueItems();
    const existingPendingUpdate = queue.find(
      (q) =>
        q.inspectionId === inspection.id &&
        q.mutationType === 'update_inspection' &&
        (q.status === 'pending' || q.status === 'error')
    );

    if (existingPendingUpdate) {
      const mergedPayload = {
        ...existingPendingUpdate.payload,
        data: patch.data,
        status: patch.status ?? existingPendingUpdate.payload.status,
        ...(patch.signatureId !== undefined ? { signatureId: patch.signatureId } : {}),
        ...(patch.manualSignatureDataUrl !== undefined
          ? { manualSignatureDataUrl: patch.manualSignatureDataUrl }
          : {}),
      };
      await saveSyncQueueItem({
        ...existingPendingUpdate,
        payload: mergedPayload,
        status: 'pending',
        lastError: null,
        updatedAt: now,
      });
    } else {
      await saveSyncQueueItem({
        id: crypto.randomUUID(),
        userId,
        inspectionId: inspection.id,
        mutationType: 'update_inspection',
        payload: {
          data: patch.data,
          status: patch.status ?? inspection.status,
          ...(patch.signatureId !== undefined ? { signatureId: patch.signatureId } : {}),
          ...(patch.manualSignatureDataUrl !== undefined
            ? { manualSignatureDataUrl: patch.manualSignatureDataUrl }
            : {}),
        },
        baseUpdatedAt: inspection._serverUpdatedAt ?? inspection.updated_at,
        baseVersion: inspection.version,
        status: 'pending',
        attempts: 0,
        lastError: null,
        createdAt: now,
        updatedAt: now,
      });
    }

    await appendSyncHistoryEntry({
      action: 'OFFLINE_QUEUED',
      inspectionId: inspection.id,
      inspectionNumber: inspection.inspection_number,
      details: `${description} — em fila para sincronização.`,
    });
    await refreshQueueSnapshot();
  }

  return updatedLocal;
}

export async function enqueueAddPhoto(
  inspection: InspectionRecord,
  photoInput: {
    dataUrl: string;
    category: PhotoCategory;
    caption: string;
    capturedAt: string;
    originalName: string;
  }
): Promise<InspectionRecord> {
  const userId = getActiveVaultUserId();
  const now = new Date().toISOString();
  const photoId = crypto.randomUUID();
  const localFileId = `offline-file-${photoId}`;

  await cacheEncryptedFileDataUrl(localFileId, photoInput.dataUrl);

  const nextPhotos = [
    ...(inspection.photos ?? []),
    {
      id: photoId,
      inspection_id: inspection.id,
      file_id: localFileId,
      category: photoInput.category,
      caption: photoInput.caption,
      captured_at: photoInput.capturedAt,
      created_by: userId || inspection.technician_id,
      is_deleted: false,
      created_at: now,
    },
  ];

  const updatedLocal: InspectionRecord = {
    ...inspection,
    photos: nextPhotos,
    updated_at: now,
    _syncState: 'pending',
    _localUpdatedAt: now,
    _serverUpdatedAt: inspection._serverUpdatedAt ?? inspection.updated_at,
  };
  await saveEncryptedInspection(updatedLocal);

  if (userId) {
    await saveSyncQueueItem({
      id: crypto.randomUUID(),
      userId,
      inspectionId: inspection.id,
      mutationType: 'add_photo',
      payload: {
        clientPhotoId: photoId,
        localFileId,
        dataUrl: photoInput.dataUrl,
        category: photoInput.category,
        caption: photoInput.caption,
        capturedAt: photoInput.capturedAt,
        originalName: photoInput.originalName,
      },
      baseUpdatedAt: inspection._serverUpdatedAt ?? inspection.updated_at,
      baseVersion: inspection.version,
      status: 'pending',
      attempts: 0,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    });
    await appendSyncHistoryEntry({
      action: 'OFFLINE_QUEUED',
      inspectionId: inspection.id,
      inspectionNumber: inspection.inspection_number,
      details: `Fotografia (${photoInput.category}) guardada localmente para envio.`,
    });
    await refreshQueueSnapshot();
  }

  return updatedLocal;
}

export async function enqueueUpdatePhoto(
  inspection: InspectionRecord,
  photoId: string,
  caption: string,
  category: PhotoCategory
): Promise<InspectionRecord> {
  const userId = getActiveVaultUserId();
  const now = new Date().toISOString();
  const nextPhotos = (inspection.photos ?? []).map((p) =>
    p.id === photoId ? { ...p, caption, category } : p
  );
  const updatedLocal: InspectionRecord = {
    ...inspection,
    photos: nextPhotos,
    updated_at: now,
    _syncState: 'pending',
    _localUpdatedAt: now,
    _serverUpdatedAt: inspection._serverUpdatedAt ?? inspection.updated_at,
  };
  await saveEncryptedInspection(updatedLocal);

  if (userId) {
    await saveSyncQueueItem({
      id: crypto.randomUUID(),
      userId,
      inspectionId: inspection.id,
      mutationType: 'update_photo',
      payload: { photoId, caption, category },
      baseUpdatedAt: inspection._serverUpdatedAt ?? inspection.updated_at,
      baseVersion: inspection.version,
      status: 'pending',
      attempts: 0,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    });
    await refreshQueueSnapshot();
  }
  return updatedLocal;
}

export async function enqueueRemovePhoto(
  inspection: InspectionRecord,
  photoId: string
): Promise<InspectionRecord> {
  const userId = getActiveVaultUserId();
  const now = new Date().toISOString();
  const nextPhotos = (inspection.photos ?? []).filter((p) => p.id !== photoId);
  const updatedLocal: InspectionRecord = {
    ...inspection,
    photos: nextPhotos,
    updated_at: now,
    _syncState: 'pending',
    _localUpdatedAt: now,
    _serverUpdatedAt: inspection._serverUpdatedAt ?? inspection.updated_at,
  };
  await saveEncryptedInspection(updatedLocal);

  if (userId) {
    await saveSyncQueueItem({
      id: crypto.randomUUID(),
      userId,
      inspectionId: inspection.id,
      mutationType: 'remove_photo',
      payload: { photoId },
      baseUpdatedAt: inspection._serverUpdatedAt ?? inspection.updated_at,
      baseVersion: inspection.version,
      status: 'pending',
      attempts: 0,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    });
    await refreshQueueSnapshot();
  }
  return updatedLocal;
}

export async function enqueueSubmitInspection(
  inspection: InspectionRecord,
  formData: InspectionFormData
): Promise<InspectionRecord> {
  // First ensure latest formData is enqueued
  const updated = await enqueueInspectionUpdate(
    inspection,
    { data: formData, status: inspection.status },
    'Dados finais guardados antes da submissão offline'
  );

  const userId = getActiveVaultUserId();
  const now = new Date().toISOString();
  const submittedLocal: InspectionRecord = {
    ...updated,
    status: updated.status === 'devolvida' ? 'reapresentada' : 'submetida',
    submitted_at: now,
    updated_at: now,
    _syncState: 'pending',
    _localUpdatedAt: now,
  };
  await saveEncryptedInspection(submittedLocal);

  if (userId) {
    await saveSyncQueueItem({
      id: crypto.randomUUID(),
      userId,
      inspectionId: inspection.id,
      mutationType: 'submit_inspection',
      payload: {},
      baseUpdatedAt: updated._serverUpdatedAt ?? inspection.updated_at,
      baseVersion: inspection.version,
      status: 'pending',
      attempts: 0,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    });
    await appendSyncHistoryEntry({
      action: 'OFFLINE_QUEUED',
      inspectionId: inspection.id,
      inspectionNumber: inspection.inspection_number,
      details: 'Submissão da ficha colocada em fila de sincronização automática.',
    });
    await refreshQueueSnapshot();
  }

  return submittedLocal;
}

async function advanceBaseTimestampForInspection(
  inspectionId: string,
  newServerUpdatedAt: string,
  newServerVersion: number
) {
  const remaining = await getSyncQueueItems();
  for (const item of remaining) {
    if (item.inspectionId === inspectionId && item.status !== 'conflict') {
      await saveSyncQueueItem({
        ...item,
        baseUpdatedAt: newServerUpdatedAt,
        baseVersion: newServerVersion,
      });
    }
  }
}

export async function runSyncCycle(): Promise<void> {
  if (syncPromise) return syncPromise;
  if (!isVaultUnlocked()) return;

  syncPromise = (async () => {
    const reachable = await checkServerConnectivity();
    if (!reachable) {
      await refreshQueueSnapshot();
      return;
    }

    if (!getAuthToken()) {
      await refreshQueueSnapshot();
      return;
    }

    const initialQueue = await getSyncQueueItems();
    if (initialQueue.length === 0) {
      state = {
        ...state,
        isSyncing: false,
        lastSyncAt: state.lastSyncAt ?? new Date().toISOString(),
      };
      await refreshQueueSnapshot();
      return;
    }

    state = { ...state, isSyncing: true, lastError: null };
    emit();

    const blockedInspectionIds = new Set<string>();
    for (const q of initialQueue) {
      if (q.status === 'conflict') {
        blockedInspectionIds.add(q.inspectionId);
      }
    }

    let syncedCount = 0;
    let hadTransientError = false;
    let maxAttempts = 0;

    for (const item of initialQueue) {
      if (item.status === 'conflict' || blockedInspectionIds.has(item.inspectionId)) {
        continue;
      }

      if (!(await checkServerConnectivity())) {
        hadTransientError = true;
        break;
      }

      await saveSyncQueueItem({ ...item, status: 'syncing', updatedAt: new Date().toISOString() });
      await updateLocalInspectionSyncState(item.inspectionId, 'syncing', null);
      emit();

      try {
        let serverInspection: InspectionRecord | null = null;

        if (item.mutationType === 'create_inspection') {
          const res = await apiFetch<{ inspection: InspectionRecord }>('/api/inspections', {
            method: 'POST',
            body: JSON.stringify({
              ...item.payload,
              clientMutationId: item.id,
            }),
          });
          serverInspection = res.inspection;
        } else if (item.mutationType === 'update_inspection') {
          const res = await apiFetch<{ inspection: InspectionRecord }>(`/api/inspections/${item.inspectionId}`, {
            method: 'PUT',
            body: JSON.stringify({
              ...item.payload,
              baseUpdatedAt: item.baseUpdatedAt,
              baseVersion: item.baseVersion,
              clientMutationId: item.id,
            }),
          });
          serverInspection = res.inspection;
        } else if (item.mutationType === 'add_photo') {
          const res = await apiFetch<{ inspection: InspectionRecord }>(
            `/api/inspections/${item.inspectionId}/photos`,
            {
              method: 'POST',
              body: JSON.stringify({
                clientPhotoId: item.payload.clientPhotoId,
                dataUrl: item.payload.dataUrl,
                category: item.payload.category,
                caption: item.payload.caption,
                capturedAt: item.payload.capturedAt,
                originalName: item.payload.originalName,
                clientMutationId: item.id,
              }),
            }
          );
          serverInspection = res.inspection;

          // Migrate offline-file cache entry to the confirmed server file_id for offline PDF/image viewing
          const confirmedPhoto = serverInspection.photos?.find((p) => p.id === item.payload.clientPhotoId);
          if (confirmedPhoto && item.payload.localFileId) {
            const cachedData = await getEncryptedFileDataUrl(item.payload.localFileId);
            if (cachedData) {
              await cacheEncryptedFileDataUrl(confirmedPhoto.file_id, cachedData);
            }
          }
        } else if (item.mutationType === 'update_photo') {
          const res = await apiFetch<{ inspection: InspectionRecord }>(
            `/api/inspections/${item.inspectionId}/photos/${item.payload.photoId}`,
            {
              method: 'PATCH',
              body: JSON.stringify({
                caption: item.payload.caption,
                category: item.payload.category,
                clientMutationId: item.id,
              }),
            }
          );
          serverInspection = res.inspection;
        } else if (item.mutationType === 'remove_photo') {
          const res = await apiFetch<{ inspection: InspectionRecord }>(
            `/api/inspections/${item.inspectionId}/photos/${item.payload.photoId}`,
            {
              method: 'PATCH',
              body: JSON.stringify({
                remove: true,
                clientMutationId: item.id,
              }),
            }
          );
          serverInspection = res.inspection;
        } else if (item.mutationType === 'submit_inspection') {
          const res = await apiFetch<{ inspection: InspectionRecord }>(
            `/api/inspections/${item.inspectionId}/submit`,
            {
              method: 'POST',
              body: JSON.stringify({
                baseUpdatedAt: item.baseUpdatedAt,
                baseVersion: item.baseVersion,
                clientMutationId: item.id,
              }),
            }
          );
          serverInspection = res.inspection;
        }

        // Confirmed by server: delete queue item ONLY NOW
        await deleteSyncQueueItem(item.id);
        syncedCount += 1;

        if (serverInspection) {
          await advanceBaseTimestampForInspection(
            item.inspectionId,
            serverInspection.updated_at,
            serverInspection.version
          );

          const remainingAfter = await getSyncQueueItems();
          const hasMoreForSame = remainingAfter.some((q) => q.inspectionId === item.inspectionId);

          if (!hasMoreForSame) {
            const confirmedRecord: InspectionRecord = {
              ...serverInspection,
              _syncState: 'synced',
              _serverUpdatedAt: serverInspection.updated_at,
              _syncError: null,
              _conflictServerInspection: null,
            };
            await saveEncryptedInspection(confirmedRecord);
            emitInspectionChanged(confirmedRecord);
          } else {
            // Merge server metadata (e.g., real inspection_number, photo file_ids) while keeping pending status
            const localCurr = await getEncryptedInspection(item.inspectionId);
            if (localCurr) {
              const mergedLocal: InspectionRecord = {
                ...localCurr,
                inspection_number: serverInspection.inspection_number,
                verification_code: serverInspection.verification_code,
                _serverUpdatedAt: serverInspection.updated_at,
                _syncState: 'pending',
              };
              await saveEncryptedInspection(mergedLocal);
            }
          }

          await appendSyncHistoryEntry({
            action: 'SYNC_SUCCESS',
            inspectionId: serverInspection.id,
            inspectionNumber: serverInspection.inspection_number,
            details: `Operação (${item.mutationType}) confirmada e gravada no servidor.`,
          });
        }
      } catch (err: any) {
        if (err?.status === 409 && err?.data?.code === 'SYNC_CONFLICT') {
          const srvInsp = err.data.serverInspection as InspectionRecord | undefined;
          blockedInspectionIds.add(item.inspectionId);
          await saveSyncQueueItem({
            ...item,
            status: 'conflict',
            attempts: item.attempts + 1,
            lastError: err.message,
            serverInspection: srvInsp ?? null,
            updatedAt: new Date().toISOString(),
          });
          await updateLocalInspectionSyncState(item.inspectionId, 'conflict', err.message, srvInsp ?? null);
          await appendSyncHistoryEntry({
            action: 'CONFLICT_DETECTED',
            inspectionId: item.inspectionId,
            inspectionNumber: srvInsp?.inspection_number,
            details: `Conflito de versão detectado: ${err.message}`,
          });
          await reportServerSyncLog(
            'SYNC_CONFLICT_DETECTED',
            item.inspectionId,
            `Conflito detectado ao sincronizar (${item.mutationType}): ${err.message}`
          );
          emitInspectionChanged();
        } else {
          const attempts = item.attempts + 1;
          maxAttempts = Math.max(maxAttempts, attempts);
          hadTransientError = true;
          await saveSyncQueueItem({
            ...item,
            status: 'error',
            attempts,
            lastError: err?.message || 'Falha de comunicação com o servidor.',
            updatedAt: new Date().toISOString(),
          });
          await updateLocalInspectionSyncState(
            item.inspectionId,
            'error',
            err?.message || 'Falha de comunicação com o servidor.'
          );
          await appendSyncHistoryEntry({
            action: 'SYNC_ERROR',
            inspectionId: item.inspectionId,
            details: `Erro na sincronização (${item.mutationType}): ${err?.message || 'Erro de rede'}. Dados preservados localmente.`,
          });
          if (!isNetworkFailure(err)) {
            await reportServerSyncLog(
              'SYNC_FAILED',
              item.inspectionId,
              `Falha ao sincronizar (${item.mutationType}): ${err?.message}`
            );
          }
          // Stop advancing same inspection if an earlier mutation failed
          blockedInspectionIds.add(item.inspectionId);
        }
      }
    }

    const nowIso = new Date().toISOString();
    if (syncedCount > 0) {
      await setLastSyncTimestamp(nowIso);
      await reportServerSyncLog(
        'SYNC_COMPLETED',
        undefined,
        `Sincronização automática concluída: ${syncedCount} operação(ões) confirmada(s).`
      );
    }

    state = {
      ...state,
      isSyncing: false,
      lastSyncAt: syncedCount > 0 ? nowIso : state.lastSyncAt,
    };
    await refreshQueueSnapshot();
    emitInspectionChanged();

    if (hadTransientError) {
      const delayMs = Math.min(60000, 5000 * Math.pow(2, Math.max(0, maxAttempts - 1)));
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = setTimeout(() => {
        void runSyncCycle();
      }, delayMs);
    }
  })().finally(() => {
    syncPromise = null;
  });

  return syncPromise;
}

export async function resolveConflictUseServer(inspectionId: string): Promise<InspectionRecord | null> {
  const queue = await getSyncQueueItems();
  let serverInsp: InspectionRecord | null = null;

  for (const q of queue) {
    if (q.inspectionId === inspectionId) {
      if (!serverInsp && q.serverInspection) serverInsp = q.serverInspection;
      await deleteSyncQueueItem(q.id);
    }
  }

  if (getAuthToken() && (await checkServerConnectivity())) {
    try {
      const res = await apiFetch<{ inspection: InspectionRecord }>(`/api/inspections/${inspectionId}`);
      serverInsp = res.inspection;
    } catch {
      // Fallback to stored serverInspection snapshot
    }
  }

  if (serverInsp) {
    const cleanRecord: InspectionRecord = {
      ...serverInsp,
      _syncState: 'synced',
      _serverUpdatedAt: serverInsp.updated_at,
      _syncError: null,
      _conflictServerInspection: null,
    };
    await saveEncryptedInspection(cleanRecord);
    await appendSyncHistoryEntry({
      action: 'CONFLICT_RESOLVED',
      inspectionId,
      inspectionNumber: cleanRecord.inspection_number,
      details: 'Conflito resolvido: mantida a versão mais recente do servidor.',
    });
    await reportServerSyncLog(
      'SYNC_CONFLICT_RESOLVED',
      inspectionId,
      `Conflito resolvido na ficha ${cleanRecord.inspection_number}: adoptada a versão do servidor.`
    );
    await refreshQueueSnapshot();
    emitInspectionChanged(cleanRecord);
    return cleanRecord;
  }

  await refreshQueueSnapshot();
  return null;
}

export async function resolveConflictApplyLocalOverLatest(inspectionId: string): Promise<void> {
  const local = await getEncryptedInspection(inspectionId);
  if (!local) return;

  let latestServer = local._conflictServerInspection ?? null;
  if (getAuthToken() && (await checkServerConnectivity())) {
    try {
      const res = await apiFetch<{ inspection: InspectionRecord }>(`/api/inspections/${inspectionId}`);
      latestServer = res.inspection;
    } catch {
      // Use cached conflict snapshot
    }
  }

  if (!latestServer) return;

  if (['rascunho', 'em_preenchimento', 'devolvida'].includes(latestServer.status)) {
    // Rebase pending/conflicted mutations onto the latest server updated_at/version
    const queue = await getSyncQueueItems();
    for (const q of queue) {
      if (q.inspectionId === inspectionId) {
        await saveSyncQueueItem({
          ...q,
          baseUpdatedAt: latestServer.updated_at,
          baseVersion: latestServer.version,
          status: 'pending',
          lastError: null,
          serverInspection: null,
          updatedAt: new Date().toISOString(),
        });
      }
    }
    await saveEncryptedInspection({
      ...local,
      version: latestServer.version,
      _serverUpdatedAt: latestServer.updated_at,
      _syncState: 'pending',
      _syncError: null,
      _conflictServerInspection: null,
    });
    await appendSyncHistoryEntry({
      action: 'CONFLICT_RESOLVED',
      inspectionId,
      inspectionNumber: local.inspection_number,
      details: 'Conflito resolvido: alterações locais reaplicadas sobre a versão actual do servidor.',
    });
    await refreshQueueSnapshot();
    void runSyncCycle();
    return;
  }

  // Server copy is already submitted/approved/archived -> create a new inspection copy or new version so nothing is lost
  if (!getAuthToken() || !(await checkServerConnectivity())) {
    throw new Error('É necessária ligação ao servidor para criar uma nova ficha/versão de resolução.');
  }

  let targetInspection: InspectionRecord;
  if (['aprovada', 'arquivada'].includes(latestServer.status)) {
    const verRes = await apiFetch<{ inspection: InspectionRecord }>(
      `/api/inspections/${inspectionId}/new-version`,
      {
        method: 'POST',
        body: JSON.stringify({ reason: 'Preservação de alterações offline em conflito de versão' }),
      }
    );
    targetInspection = verRes.inspection;
  } else {
    const newId = crypto.randomUUID();
    const createRes = await apiFetch<{ inspection: InspectionRecord }>('/api/inspections', {
      method: 'POST',
      body: JSON.stringify({
        clientId: newId,
        templateId: local.template_id,
        data: local.data,
        status: 'em_preenchimento',
      }),
    });
    targetInspection = createRes.inspection;
  }

  // Apply local form edits to the newly opened editable version/copy
  const updRes = await apiFetch<{ inspection: InspectionRecord }>(`/api/inspections/${targetInspection.id}`, {
    method: 'PUT',
    body: JSON.stringify({
      data: local.data,
      status: 'em_preenchimento',
      baseUpdatedAt: targetInspection.updated_at,
      baseVersion: targetInspection.version,
    }),
  });
  targetInspection = updRes.inspection;

  // Replay any offline photos that were queued on the conflicted inspection
  const queue = await getSyncQueueItems();
  for (const q of queue) {
    if (q.inspectionId === inspectionId) {
      if (q.mutationType === 'add_photo' && q.payload?.dataUrl) {
        const photoRes = await apiFetch<{ inspection: InspectionRecord }>(
          `/api/inspections/${targetInspection.id}/photos`,
          {
            method: 'POST',
            body: JSON.stringify({
              dataUrl: q.payload.dataUrl,
              category: q.payload.category,
              caption: q.payload.caption,
              capturedAt: q.payload.capturedAt,
              originalName: q.payload.originalName,
            }),
          }
        );
        targetInspection = photoRes.inspection;
      }
      await deleteSyncQueueItem(q.id);
    }
  }

  // Restore original server record cleanly in local vault AND save new version/copy
  await saveEncryptedInspection({
    ...latestServer,
    _syncState: 'synced',
    _serverUpdatedAt: latestServer.updated_at,
    _syncError: null,
    _conflictServerInspection: null,
  });
  await saveEncryptedInspection({
    ...targetInspection,
    _syncState: 'synced',
    _serverUpdatedAt: targetInspection.updated_at,
    _syncError: null,
    _conflictServerInspection: null,
  });

  await appendSyncHistoryEntry({
    action: 'CONFLICT_RESOLVED',
    inspectionId: targetInspection.id,
    inspectionNumber: targetInspection.inspection_number,
    details: `Conflito resolvido sem perda de dados: criada nova ficha/versão ${targetInspection.inspection_number} (v${targetInspection.version}).`,
  });
  await reportServerSyncLog(
    'SYNC_CONFLICT_RESOLVED',
    targetInspection.id,
    `Conflito resolvido preservando alterações offline na ficha ${targetInspection.inspection_number} (v${targetInspection.version}).`
  );
  await refreshQueueSnapshot();
  emitInspectionChanged(targetInspection);
}

export async function getMergedInspectionsFromVault(filters?: {
  status?: string;
  technicianId?: string;
  condominium?: string;
  search?: string;
  dateFrom?: string;
  dateTo?: string;
}): Promise<InspectionRecord[]> {
  const all = await getAllEncryptedInspections();
  return all.filter((insp) => {
    if (filters?.status && filters.status !== 'all' && insp.status !== filters.status) return false;
    if (filters?.technicianId && filters.technicianId !== 'all' && insp.technician_id !== filters.technicianId)
      return false;
    if (
      filters?.condominium &&
      !insp.condominium.toLowerCase().includes(filters.condominium.toLowerCase())
    )
      return false;
    if (filters?.dateFrom && insp.inspection_date < filters.dateFrom) return false;
    if (filters?.dateTo && insp.inspection_date > filters.dateTo) return false;
    if (filters?.search) {
      const s = filters.search.toLowerCase();
      const hit =
        insp.inspection_number.toLowerCase().includes(s) ||
        insp.house_number.toLowerCase().includes(s) ||
        insp.street.toLowerCase().includes(s) ||
        insp.technician_name.toLowerCase().includes(s);
      if (!hit) return false;
    }
    return true;
  });
}
