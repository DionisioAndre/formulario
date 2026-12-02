import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  Check,
  CheckCircle2,
  AlertTriangle,
  FileDown,
  History,
  Lock,
  Save,
  Send,
  Trash2,
  Upload,
  WifiOff,
  RotateCcw,
  Forward,
  XCircle,
  Archive,
  GitBranch,
  GitMerge,
  Clock,
  RefreshCw,
} from 'lucide-react';
import { apiFetch, getAuthToken } from '../lib/api.ts';
import { compressPhotoFile } from '../lib/imageProcessing.ts';
import {
  cacheEncryptedFileDataUrl,
  getEncryptedInspection,
  saveEncryptedInspection,
} from '../lib/offlineVault.ts';
import {
  enqueueAddPhoto,
  enqueueInspectionUpdate,
  enqueueRemovePhoto,
  enqueueSubmitInspection,
  enqueueUpdatePhoto,
  resolveConflictApplyLocalOverLatest,
  resolveConflictUseServer,
  runSyncCycle,
  subscribeSyncState,
  type SyncEngineSnapshot,
} from '../lib/syncEngine.ts';
import { AuthImage } from './AuthImage.tsx';
import { SignatureCanvasPad } from './SignatureCanvasPad.tsx';
import { InspectionDocumentModal } from './InspectionDocumentModal.tsx';
import {
  PHOTO_CATEGORY_LABELS,
  STATUS_LABELS,
  type InspectionFormData,
  type InspectionRecord,
  type PaintRating,
  type PhotoCategory,
  type UserRecord,
} from '../types/vistoria.ts';

interface InspectionFormProps {
  inspection: InspectionRecord;
  currentUser: UserRecord;
  approvedSignature: { id: string; file_id: string } | null;
  activeStamp: { id: string; version: number; entity_name: string; file_id: string } | null;
  onBack: () => void;
  onUpdated: (updated: InspectionRecord) => void;
}

const STEPS = [
  { id: 1, short: '1. Imóvel', title: 'Secção 1 — Identificação do Imóvel' },
  { id: 2, short: '2. Residência', title: 'Secção 2 — Características da Residência' },
  { id: 3, short: '3. Pintura', title: 'Secção 3 — Estado Actual da Pintura Exterior' },
  { id: 4, short: '4. Andaimes', title: 'Secção 4 — Condições de Acesso e Andaimes' },
  { id: 5, short: '5. Solo', title: 'Secção 5 — Inclinação e Condições do Solo' },
  { id: 6, short: '6. Trabalhos', title: 'Secção 6 — Trabalhos Complementares' },
  { id: 7, short: '7. Segurança', title: 'Secção 7 — Segurança e Logística' },
  { id: 8, short: '8. Observações', title: 'Secção 8 — Observações Gerais do Técnico' },
  { id: 9, short: '9. Conclusão', title: 'Secção 9 — Conclusão da Vistoria' },
  { id: 10, short: '10. Fotografias', title: 'Secção 10 — Registo Fotográfico' },
  { id: 11, short: '11. Assinatura', title: 'Validação, Assinatura e Submissão' },
];

const PAINT_ELEMENTS: { key: keyof InspectionFormData['sec3']['elements']; label: string }[] = [
  { key: 'pintura_fachadas', label: 'Pintura das fachadas' },
  { key: 'paredes_exteriores', label: 'Paredes exteriores' },
  { key: 'muros_exteriores', label: 'Muros exteriores' },
  { key: 'colunas_pilares', label: 'Colunas e pilares' },
  { key: 'beirais_platibandas', label: 'Beirais e platibandas' },
  { key: 'portoes_grades', label: 'Portões e grades' },
];

const PROBLEMS_LIST = [
  'Tinta descascada',
  'Fissuras / rachaduras',
  'Humidade',
  'Manchas de infiltração',
  'Bolor / fungos',
  'Desgaste da pintura',
  'Reboco danificado',
  'Salitre',
  'Outros',
];

const OBSTACLES_LIST = [
  'Árvores',
  'Cabos eléctricos',
  'Muros',
  'Passeios',
  'Telhados / coberturas',
  'Tubagens',
  'Outros',
];

const EQUIPMENT_LIST = [
  'Andaime convencional',
  'Móvel',
  'Escada profissional',
  'Plataforma elevatória',
  'Outro',
];

const SURFACE_LIST = ['Terra', 'Cimento', 'Betão', 'Pavimento / calçada', 'Areia', 'Outro'];

const COMPLEMENTARY_WORKS = [
  'Lavagem das fachadas',
  'Raspagem da tinta antiga',
  'Lixagem das paredes',
  'Tratamento de fissuras',
  'Reparação do reboco',
  'Tratamento de humidade',
  'Aplicação de primário / selante',
  'Aplicação de massa',
  'Protecção de portas e janelas',
  'Protecção de pavimentos e jardins',
  'Outros',
];

const CONCLUSIONS_LIST = [
  'Está em condições para início dos trabalhos',
  'Necessita de trabalhos preparatórios',
  'Necessita de preparação especial para instalação de andaimes',
  'Necessita de medidas adicionais de segurança',
  'Necessita de nova avaliação técnica',
];

function isNetworkOrOfflineError(err: any): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return true;
  if (!getAuthToken()) return true;
  if (!err) return false;
  if (err.name === 'TypeError' || err.name === 'AbortError') return true;
  return err.status === undefined || err.status === 0 || err.status >= 502;
}

export function InspectionForm({
  inspection: initialInspection,
  currentUser,
  approvedSignature,
  activeStamp,
  onBack,
  onUpdated,
}: InspectionFormProps) {
  const [inspection, setInspection] = useState<InspectionRecord>(initialInspection);
  const [formData, setFormData] = useState<InspectionFormData>(initialInspection.data);
  const [activeStep, setActiveStep] = useState(1);

  const [syncSnap, setSyncSnap] = useState<SyncEngineSnapshot | null>(null);
  const [saving, setSaving] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(initialInspection.updated_at);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Photo upload controls
  const [photoCategory, setPhotoCategory] = useState<PhotoCategory>('fachada_frontal');
  const [photoCaption, setPhotoCaption] = useState('');
  const [uploadingPhoto, setUploadingPhoto] = useState(false);

  // Signature mode on Step 11
  const [sigTab, setSigTab] = useState<'saved' | 'manual'>('saved');

  // Confirmation & PDF modals
  const [confirmSubmitOpen, setConfirmSubmitOpen] = useState(false);
  const [confirmNewVersionOpen, setConfirmNewVersionOpen] = useState(false);
  const [newVersionReason, setNewVersionReason] = useState('');
  const [pdfModalOpen, setPdfModalOpen] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [resolvingConflict, setResolvingConflict] = useState(false);

  // Review note for Supervisor/Admin
  const [reviewNote, setReviewNote] = useState('');
  const [reviewing, setReviewing] = useState(false);

  const dirtyRef = useRef(false);
  const vaultSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isOnline = syncSnap ? syncSnap.connectivity === 'online' : typeof navigator !== 'undefined' ? navigator.onLine : true;

  const isEditable =
    ['rascunho', 'em_preenchimento', 'devolvida'].includes(inspection.status) &&
    (inspection.technician_id === currentUser.id || currentUser.role === 'admin');

  useEffect(() => {
    return subscribeSyncState(setSyncSnap);
  }, []);

  // Sync incoming updates when prop changes (e.g., after background sync resolves)
  useEffect(() => {
    let active = true;
    getEncryptedInspection(initialInspection.id).then((local) => {
      if (!active) return;
      if (
        local &&
        (local._syncState === 'pending' || local._syncState === 'conflict' || local._syncState === 'error') &&
        local.updated_at >= initialInspection.updated_at
      ) {
        setInspection(local);
        if (!dirtyRef.current) {
          setFormData(local.data);
        }
      } else {
        setInspection(initialInspection);
        if (!dirtyRef.current) {
          setFormData(initialInspection.data);
        }
      }
    });
    return () => {
      active = false;
    };
  }, [initialInspection]);

  const updateForm = (updater: (prev: InspectionFormData) => InspectionFormData) => {
    if (!isEditable) return;
    setFormData((prev) => {
      const next = updater(prev);
      dirtyRef.current = true;
      if (vaultSaveTimerRef.current) clearTimeout(vaultSaveTimerRef.current);
      vaultSaveTimerRef.current = setTimeout(() => {
        const now = new Date().toISOString();
        void saveEncryptedInspection({
          ...inspection,
          data: next,
          updated_at: now,
          _syncState: 'pending',
          _localUpdatedAt: now,
          _serverUpdatedAt: inspection._serverUpdatedAt ?? inspection.updated_at,
        });
      }, 300);
      return next;
    });
  };

  const persistDraft = async (silent = false) => {
    if (!isEditable) return;
    const nextStatus = inspection.status === 'rascunho' ? 'em_preenchimento' : inspection.status;

    if (!navigator.onLine || !getAuthToken()) {
      const queued = await enqueueInspectionUpdate(
        inspection,
        { data: formData, status: nextStatus },
        'Rascunho guardado localmente em modo offline'
      );
      dirtyRef.current = false;
      setInspection(queued);
      setLastSavedAt(queued.updated_at);
      onUpdated(queued);
      if (!silent) {
        setFeedback({
          type: 'ok',
          text: 'Sem ligação ao servidor. Dados encriptados localmente — pendentes de sincronização automática.',
        });
      }
      return;
    }

    setSaving(true);
    try {
      const res = await apiFetch<{ inspection: InspectionRecord }>(`/api/inspections/${inspection.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          data: formData,
          status: nextStatus,
          baseUpdatedAt: inspection._serverUpdatedAt ?? inspection.updated_at,
          baseVersion: inspection.version,
        }),
      });
      dirtyRef.current = false;
      const syncedRecord: InspectionRecord = {
        ...res.inspection,
        _syncState: 'synced',
        _serverUpdatedAt: res.inspection.updated_at,
      };
      await saveEncryptedInspection(syncedRecord);
      setInspection(syncedRecord);
      setLastSavedAt(syncedRecord.updated_at);
      onUpdated(syncedRecord);
      if (!silent) {
        setFeedback({ type: 'ok', text: 'Rascunho guardado e confirmado no servidor.' });
      }
    } catch (err: any) {
      if (err?.status === 409 && err?.data?.code === 'SYNC_CONFLICT') {
        const queued = await enqueueInspectionUpdate(
          inspection,
          { data: formData, status: nextStatus },
          'Conflito de versão detectado ao guardar'
        );
        const conflicted: InspectionRecord = {
          ...queued,
          _syncState: 'conflict',
          _syncError: err.message,
          _conflictServerInspection: err.data.serverInspection ?? null,
        };
        await saveEncryptedInspection(conflicted);
        setInspection(conflicted);
        onUpdated(conflicted);
        setFeedback({ type: 'err', text: err.message });
      } else if (isNetworkOrOfflineError(err)) {
        const queued = await enqueueInspectionUpdate(
          inspection,
          { data: formData, status: nextStatus },
          'Falha de rede: rascunho colocado em fila de sincronização'
        );
        dirtyRef.current = false;
        setInspection(queued);
        setLastSavedAt(queued.updated_at);
        onUpdated(queued);
        if (!silent) {
          setFeedback({
            type: 'ok',
            text: 'Ligação instável. Os dados foram guardados localmente e serão sincronizados automaticamente.',
          });
        }
      } else if (!silent) {
        setFeedback({ type: 'err', text: err.message });
      }
    } finally {
      setSaving(false);
    }
  };

  // Auto-save interval every 8 seconds (online saves directly; offline queues encrypted delta)
  useEffect(() => {
    if (!isEditable) return;
    const timer = setInterval(() => {
      if (dirtyRef.current) {
        void persistDraft(true);
      }
    }, 8000);
    return () => clearInterval(timer);
  });

  // Progress calculation across core sections
  const progressPct = useMemo(() => {
    let completed = 0;
    if (formData.sec1.houseNumber && formData.sec1.street && formData.sec1.inspectionDate) completed++;
    if (formData.sec2.residenceType && formData.sec2.floors && formData.sec2.paintAreaSqm) completed++;
    if (formData.sec3.generalState) completed++;
    if (formData.sec4.assemblySpace && formData.sec4.residenceAccess && formData.sec4.scaffoldNeeded) completed++;
    if (formData.sec5.slope && formData.sec5.stability) completed++;
    if (formData.sec6.complementaryWorks.length > 0) completed++;
    if (formData.sec7.workerRisks && (formData.sec7.workerRisks !== 'Sim' || formData.sec7.riskDescription)) completed++;
    if (formData.sec8.generalObservations.trim().length > 0) completed++;
    if (formData.sec9.conclusions.length > 0) completed++;
    if ((inspection.photos?.length ?? 0) > 0) completed++;
    if (inspection.signature_file_id) completed++;
    return Math.round((completed / 11) * 100);
  }, [formData, inspection.photos, inspection.signature_file_id]);

  const toggleArrayValue = (arr: string[], value: string): string[] =>
    arr.includes(value) ? arr.filter((v) => v !== value) : [...arr, value];

  const handlePhotoUpload = async (files: FileList | null) => {
    if (!files || files.length === 0 || !isEditable) return;
    setUploadingPhoto(true);
    setFeedback(null);
    let savedOfflineCount = 0;
    let savedOnlineCount = 0;
    try {
      let currentInsp = inspection;
      for (const file of Array.from(files)) {
        const compressed = await compressPhotoFile(file, 1400, 0.84);
        const capturedAt = new Date().toISOString();

        if (!navigator.onLine || !getAuthToken()) {
          currentInsp = await enqueueAddPhoto(currentInsp, {
            dataUrl: compressed,
            category: photoCategory,
            caption: photoCaption,
            capturedAt,
            originalName: file.name,
          });
          savedOfflineCount++;
          continue;
        }

        try {
          const clientPhotoId = crypto.randomUUID();
          const res = await apiFetch<{ inspection: InspectionRecord }>(`/api/inspections/${currentInsp.id}/photos`, {
            method: 'POST',
            body: JSON.stringify({
              clientPhotoId,
              dataUrl: compressed,
              category: photoCategory,
              caption: photoCaption,
              capturedAt,
              originalName: file.name,
            }),
          });
          const confirmedPhoto = res.inspection.photos?.find((p) => p.id === clientPhotoId);
          if (confirmedPhoto) {
            await cacheEncryptedFileDataUrl(confirmedPhoto.file_id, compressed);
          }
          currentInsp = {
            ...res.inspection,
            _syncState: currentInsp._syncState === 'pending' ? 'pending' : 'synced',
            _serverUpdatedAt: res.inspection.updated_at,
          };
          await saveEncryptedInspection(currentInsp);
          savedOnlineCount++;
        } catch (err: any) {
          if (isNetworkOrOfflineError(err)) {
            currentInsp = await enqueueAddPhoto(currentInsp, {
              dataUrl: compressed,
              category: photoCategory,
              caption: photoCaption,
              capturedAt,
              originalName: file.name,
            });
            savedOfflineCount++;
          } else {
            throw err;
          }
        }
      }

      setInspection(currentInsp);
      onUpdated(currentInsp);
      setPhotoCaption('');
      if (savedOfflineCount > 0) {
        setFeedback({
          type: 'ok',
          text: `${savedOfflineCount} fotografia(s) encriptada(s) localmente — serão enviadas automaticamente quando houver ligação.`,
        });
      } else if (savedOnlineCount > 0) {
        setFeedback({ type: 'ok', text: 'Fotografia(s) anexada(s) ao registo com data e hora.' });
      }
    } catch (err: any) {
      setFeedback({ type: 'err', text: err.message });
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleUpdatePhotoMeta = async (photoId: string, caption: string, category: PhotoCategory) => {
    if (!navigator.onLine || !getAuthToken()) {
      const updated = await enqueueUpdatePhoto(inspection, photoId, caption, category);
      setInspection(updated);
      onUpdated(updated);
      return;
    }

    try {
      const res = await apiFetch<{ inspection: InspectionRecord }>(
        `/api/inspections/${inspection.id}/photos/${photoId}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ caption, category }),
        }
      );
      const synced: InspectionRecord = {
        ...res.inspection,
        _syncState: 'synced',
        _serverUpdatedAt: res.inspection.updated_at,
      };
      await saveEncryptedInspection(synced);
      setInspection(synced);
      onUpdated(synced);
    } catch (err: any) {
      if (isNetworkOrOfflineError(err)) {
        const updated = await enqueueUpdatePhoto(inspection, photoId, caption, category);
        setInspection(updated);
        onUpdated(updated);
      } else {
        setFeedback({ type: 'err', text: err.message });
      }
    }
  };

  const handleRemovePhoto = async (photoId: string) => {
    if (!navigator.onLine || !getAuthToken()) {
      const updated = await enqueueRemovePhoto(inspection, photoId);
      setInspection(updated);
      onUpdated(updated);
      return;
    }

    try {
      const res = await apiFetch<{ inspection: InspectionRecord }>(
        `/api/inspections/${inspection.id}/photos/${photoId}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ remove: true }),
        }
      );
      const synced: InspectionRecord = {
        ...res.inspection,
        _syncState: 'synced',
        _serverUpdatedAt: res.inspection.updated_at,
      };
      await saveEncryptedInspection(synced);
      setInspection(synced);
      onUpdated(synced);
    } catch (err: any) {
      if (isNetworkOrOfflineError(err)) {
        const updated = await enqueueRemovePhoto(inspection, photoId);
        setInspection(updated);
        onUpdated(updated);
      } else {
        setFeedback({ type: 'err', text: err.message });
      }
    }
  };

  const handleApplyApprovedSignature = async () => {
    if (!approvedSignature || !isEditable) return;
    setSaving(true);
    setFeedback(null);

    const applyOfflineSig = async () => {
      const baseUpdated = {
        ...inspection,
        signature_id: approvedSignature.id,
        signature_file_id: approvedSignature.file_id,
        manual_signature_file_id: null,
        signature_applied_at: new Date().toISOString(),
      };
      const queued = await enqueueInspectionUpdate(
        baseUpdated,
        { data: formData, signatureId: approvedSignature.id },
        'Assinatura aprovada aplicada offline'
      );
      setInspection(queued);
      onUpdated(queued);
      setFeedback({
        type: 'ok',
        text: 'Assinatura aprovada aplicada localmente (será sincronizada automaticamente).',
      });
    };

    try {
      if (!navigator.onLine || !getAuthToken()) {
        await applyOfflineSig();
        return;
      }
      const res = await apiFetch<{ inspection: InspectionRecord }>(`/api/inspections/${inspection.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          data: formData,
          signatureId: approvedSignature.id,
          baseUpdatedAt: inspection._serverUpdatedAt ?? inspection.updated_at,
          baseVersion: inspection.version,
        }),
      });
      const synced: InspectionRecord = {
        ...res.inspection,
        _syncState: 'synced',
        _serverUpdatedAt: res.inspection.updated_at,
      };
      await saveEncryptedInspection(synced);
      setInspection(synced);
      onUpdated(synced);
      setFeedback({ type: 'ok', text: 'Assinatura aprovada aplicada à ficha.' });
    } catch (err: any) {
      if (isNetworkOrOfflineError(err)) {
        await applyOfflineSig();
      } else {
        setFeedback({ type: 'err', text: err.message });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleApplyManualSignature = async (dataUrl: string) => {
    if (!isEditable) return;
    setSaving(true);
    setFeedback(null);

    const applyOfflineManualSig = async () => {
      const offlineSigFileId = `offline-file-sig-${inspection.id}-${Date.now()}`;
      await cacheEncryptedFileDataUrl(offlineSigFileId, dataUrl);
      const baseUpdated = {
        ...inspection,
        signature_id: null,
        manual_signature_file_id: offlineSigFileId,
        signature_file_id: offlineSigFileId,
        signature_applied_at: new Date().toISOString(),
      };
      const queued = await enqueueInspectionUpdate(
        baseUpdated,
        { data: formData, manualSignatureDataUrl: dataUrl },
        'Assinatura manual registada offline'
      );
      setInspection(queued);
      onUpdated(queued);
      setFeedback({
        type: 'ok',
        text: 'Assinatura manual encriptada localmente (aguarda sincronização).',
      });
    };

    try {
      if (!navigator.onLine || !getAuthToken()) {
        await applyOfflineManualSig();
        return;
      }
      const res = await apiFetch<{ inspection: InspectionRecord }>(`/api/inspections/${inspection.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          data: formData,
          manualSignatureDataUrl: dataUrl,
          baseUpdatedAt: inspection._serverUpdatedAt ?? inspection.updated_at,
          baseVersion: inspection.version,
        }),
      });
      if (res.inspection.signature_file_id) {
        await cacheEncryptedFileDataUrl(res.inspection.signature_file_id, dataUrl);
      }
      const synced: InspectionRecord = {
        ...res.inspection,
        _syncState: 'synced',
        _serverUpdatedAt: res.inspection.updated_at,
      };
      await saveEncryptedInspection(synced);
      setInspection(synced);
      onUpdated(synced);
      setFeedback({ type: 'ok', text: 'Assinatura manual registada na ficha.' });
    } catch (err: any) {
      if (isNetworkOrOfflineError(err)) {
        await applyOfflineManualSig();
      } else {
        setFeedback({ type: 'err', text: err.message });
      }
    } finally {
      setSaving(false);
    }
  };

  const validateRequiredBeforeSubmit = (): string[] => {
    const d = formData;
    const missing: string[] = [];
    if (!d.sec1?.houseNumber?.trim()) missing.push('Número da casa (Secção 1)');
    if (!d.sec1?.street?.trim()) missing.push('Rua / Avenida (Secção 1)');
    if (!d.sec1?.inspectionDate?.trim()) missing.push('Data da vistoria (Secção 1)');
    if (!d.sec2?.residenceType?.trim()) missing.push('Tipo de residência (Secção 2)');
    if (!d.sec2?.floors?.trim()) missing.push('Número de pisos (Secção 2)');
    if (!d.sec2?.paintAreaSqm?.trim()) missing.push('Área de pintura em m² (Secção 2)');
    if (!d.sec3?.generalState?.trim()) missing.push('Estado geral da pintura (Secção 3)');
    if (!d.sec4?.assemblySpace?.trim()) missing.push('Espaço para montagem de andaimes (Secção 4)');
    if (!d.sec4?.residenceAccess?.trim()) missing.push('Acesso à residência (Secção 4)');
    if (!d.sec4?.scaffoldNeeded?.trim()) missing.push('Necessidade de andaimes (Secção 4)');
    if (!d.sec5?.slope?.trim()) missing.push('Inclinação do terreno (Secção 5)');
    if (!d.sec5?.stability?.trim()) missing.push('Estabilidade do solo (Secção 5)');
    if (!d.sec7?.workerRisks?.trim()) missing.push('Riscos identificados para os trabalhadores (Secção 7)');
    if (d.sec7?.workerRisks === 'Sim' && !d.sec7?.riskDescription?.trim()) {
      missing.push('Descrição obrigatória dos riscos identificados (Secção 7)');
    }
    if (!d.sec9?.conclusions || d.sec9.conclusions.length === 0) {
      missing.push('Conclusão da vistoria (Secção 9)');
    }
    if (!inspection.signature_id && !inspection.manual_signature_file_id && !inspection.signature_file_id) {
      missing.push('Assinatura do técnico responsável');
    }
    return missing;
  };

  const handleFinalSubmit = async () => {
    setConfirmSubmitOpen(false);
    setFeedback(null);

    const missing = validateRequiredBeforeSubmit();
    if (missing.length > 0) {
      setFeedback({
        type: 'err',
        text: `Campos obrigatórios em falta: ${missing.join('; ')}.`,
      });
      return;
    }

    setSaving(true);
    const submitOffline = async () => {
      const queued = await enqueueSubmitInspection(inspection, formData);
      dirtyRef.current = false;
      setInspection(queued);
      onUpdated(queued);
      setFeedback({
        type: 'ok',
        text: 'Ficha validada e submetida localmente em modo offline. Será enviada automaticamente assim que a ligação voltar.',
      });
    };

    try {
      if (!navigator.onLine || !getAuthToken()) {
        await submitOffline();
        return;
      }

      // Flush any earlier pending queue items for this inspection first if needed
      await runSyncCycle();

      await apiFetch(`/api/inspections/${inspection.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          data: formData,
          baseUpdatedAt: inspection._serverUpdatedAt ?? inspection.updated_at,
          baseVersion: inspection.version,
        }),
      });
      const res = await apiFetch<{ inspection: InspectionRecord }>(`/api/inspections/${inspection.id}/submit`, {
        method: 'POST',
      });
      dirtyRef.current = false;
      const synced: InspectionRecord = {
        ...res.inspection,
        _syncState: 'synced',
        _serverUpdatedAt: res.inspection.updated_at,
      };
      await saveEncryptedInspection(synced);
      setInspection(synced);
      onUpdated(synced);
      setFeedback({ type: 'ok', text: 'Ficha submetida com sucesso para validação técnica.' });
    } catch (err: any) {
      if (isNetworkOrOfflineError(err)) {
        await submitOffline();
      } else {
        setFeedback({ type: 'err', text: err.message });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleReviewAction = async (
    action: 'start_review' | 'return' | 'approve' | 'reject' | 'forward_admin' | 'archive'
  ) => {
    if (!navigator.onLine || !getAuthToken()) {
      setFeedback({
        type: 'err',
        text: 'A validação administrativa e emissão de carimbo requerem ligação activa ao servidor.',
      });
      return;
    }
    setReviewing(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ inspection: InspectionRecord }>(`/api/inspections/${inspection.id}/review`, {
        method: 'POST',
        body: JSON.stringify({ action, reviewNote }),
      });
      const synced: InspectionRecord = {
        ...res.inspection,
        _syncState: 'synced',
        _serverUpdatedAt: res.inspection.updated_at,
      };
      await saveEncryptedInspection(synced);
      setInspection(synced);
      onUpdated(synced);
      setReviewNote('');
      setFeedback({ type: 'ok', text: `Operação registada. Estado actual: ${STATUS_LABELS[res.inspection.status]}.` });
    } catch (err: any) {
      setFeedback({ type: 'err', text: err.message });
    } finally {
      setReviewing(false);
    }
  };

  const handleCreateNewVersion = async () => {
    if (!navigator.onLine || !getAuthToken()) {
      setFeedback({
        type: 'err',
        text: 'A abertura de uma nova versão oficial requer ligação activa ao servidor.',
      });
      return;
    }
    setConfirmNewVersionOpen(false);
    setSaving(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ inspection: InspectionRecord }>(`/api/inspections/${inspection.id}/new-version`, {
        method: 'POST',
        body: JSON.stringify({ reason: newVersionReason }),
      });
      const synced: InspectionRecord = {
        ...res.inspection,
        _syncState: 'synced',
        _serverUpdatedAt: res.inspection.updated_at,
      };
      await saveEncryptedInspection(synced);
      setInspection(synced);
      setFormData(synced.data);
      onUpdated(synced);
      setNewVersionReason('');
      setFeedback({ type: 'ok', text: `Nova versão v${res.inspection.version} aberta para edição.` });
    } catch (err: any) {
      setFeedback({ type: 'err', text: err.message });
    } finally {
      setSaving(false);
    }
  };

  const canReview =
    currentUser.role !== 'tecnico' &&
    ['submetida', 'em_analise', 'reapresentada'].includes(inspection.status);

  const localSyncState = inspection._syncState ?? 'synced';

  return (
    <div className="space-y-6">
      {/* Top Action Header */}
      <div className="bg-white border border-neutral-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <button
              type="button"
              onClick={async () => {
                if (dirtyRef.current && isEditable) {
                  await persistDraft(true);
                }
                onBack();
              }}
              className="p-2 text-neutral-600 hover:text-neutral-950 bg-neutral-100 hover:bg-neutral-200 rounded-md transition-colors shrink-0"
              aria-label="Voltar à lista"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-500">
                <span className="font-mono font-semibold text-neutral-950">{inspection.inspection_number}</span>
                <span>·</span>
                <span className="font-mono">v{inspection.version}</span>
                <span>·</span>
                <span className="font-semibold text-orange-600">{STATUS_LABELS[inspection.status]}</span>
                <span>·</span>
                {localSyncState === 'pending' && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-orange-50 text-orange-800 border border-orange-200 rounded font-semibold">
                    <Clock className="w-3 h-3" />
                    Pendente de sincronização
                  </span>
                )}
                {localSyncState === 'syncing' && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-blue-50 text-blue-800 border border-blue-200 rounded font-semibold">
                    <RefreshCw className="w-3 h-3 animate-spin" />
                    A sincronizar
                  </span>
                )}
                {localSyncState === 'error' && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-red-50 text-red-800 border border-red-200 rounded font-semibold">
                    <AlertTriangle className="w-3 h-3" />
                    Erro na sincronização
                  </span>
                )}
                {localSyncState === 'conflict' && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-red-100 text-red-900 border border-red-300 rounded font-semibold">
                    <GitMerge className="w-3 h-3" />
                    Conflito de versão
                  </span>
                )}
                {localSyncState === 'synced' && (
                  <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                    <CheckCircle2 className="w-3 h-3" />
                    Sincronizado
                  </span>
                )}
                {!isOnline && (
                  <span className="inline-flex items-center gap-1 text-amber-700 font-semibold">
                    <WifiOff className="w-3.5 h-3.5" />
                    Offline
                  </span>
                )}
              </div>
              <h1 className="font-display text-lg sm:text-xl font-bold text-neutral-950 mt-0.5">
                {inspection.template_title || 'FICHA DE VISTORIA TÉCNICA — TRABALHOS DE PINTURA EXTERIOR'}
              </h1>
              <p className="text-xs text-neutral-600 mt-0.5">
                {inspection.condominium} · Técnico: {inspection.technician_name}
                {lastSavedAt && ` · Última gravação: ${new Date(lastSavedAt).toLocaleTimeString('pt-PT')}`}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowHistory((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-neutral-800 bg-neutral-100 hover:bg-neutral-200 rounded-md whitespace-nowrap"
            >
              <History className="w-3.5 h-3.5" />
              Versões ({inspection.versions?.length ?? 1})
            </button>
            <button
              type="button"
              onClick={() => setPdfModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-neutral-800 bg-neutral-100 hover:bg-neutral-200 rounded-md whitespace-nowrap"
            >
              <FileDown className="w-3.5 h-3.5" />
              PDF / Imprimir
            </button>
            {isEditable && (
              <>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => persistDraft(false)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-neutral-950 hover:bg-neutral-800 rounded-md disabled:opacity-50 whitespace-nowrap"
                >
                  <Save className="w-3.5 h-3.5" />
                  {saving ? 'A guardar...' : 'Guardar Rascunho'}
                </button>
                {(currentUser.permissions.can_submit_inspection || currentUser.role === 'admin') && (
                  <button
                    type="button"
                    onClick={() => setConfirmSubmitOpen(true)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-orange-600 hover:bg-orange-700 rounded-md whitespace-nowrap"
                  >
                    <Send className="w-3.5 h-3.5" />
                    Submeter Ficha
                  </button>
                )}
              </>
            )}
            {['aprovada', 'arquivada'].includes(inspection.status) &&
              (currentUser.role === 'admin' || inspection.technician_id === currentUser.id) && (
                <button
                  type="button"
                  onClick={() => setConfirmNewVersionOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-neutral-950 bg-amber-100 hover:bg-amber-200 rounded-md whitespace-nowrap"
                >
                  <GitBranch className="w-3.5 h-3.5" />
                  Criar Nova Versão
                </button>
              )}
          </div>
        </div>

        {/* Progress bar */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-neutral-600 font-medium">Progresso de preenchimento</span>
            <span className="font-mono font-semibold text-neutral-900 tabular-nums">{progressPct}%</span>
          </div>
          <div className="h-1.5 w-full bg-neutral-100 rounded-full overflow-hidden">
            <div
              className="h-full bg-orange-600 transition-all duration-300"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>
      </div>

      {/* Sync Conflict Resolution Banner */}
      {localSyncState === 'conflict' && (
        <div className="p-4 border border-red-200 bg-red-50 rounded-lg space-y-3 text-xs text-red-950">
          <div className="flex items-start gap-2.5">
            <GitMerge className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold text-sm">Conflito de Sincronização Detectado</p>
              <p className="mt-0.5">
                {inspection._syncError ||
                  'Existe uma versão mais recente desta ficha no servidor. Os seus dados locais foram preservados e nenhuma informação foi substituída silenciosamente.'}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2 pl-7">
            <button
              type="button"
              disabled={resolvingConflict}
              onClick={async () => {
                setResolvingConflict(true);
                try {
                  const srv = await resolveConflictUseServer(inspection.id);
                  if (srv) {
                    dirtyRef.current = false;
                    setInspection(srv);
                    setFormData(srv.data);
                    onUpdated(srv);
                    setFeedback({ type: 'ok', text: 'Versão do servidor adoptada com sucesso.' });
                  }
                } finally {
                  setResolvingConflict(false);
                }
              }}
              className="px-3 py-1.5 font-semibold bg-white border border-red-300 text-neutral-900 hover:bg-neutral-100 rounded-md"
            >
              Adoptar Versão do Servidor
            </button>
            <button
              type="button"
              disabled={resolvingConflict}
              onClick={async () => {
                setResolvingConflict(true);
                try {
                  await resolveConflictApplyLocalOverLatest(inspection.id);
                  setFeedback({
                    type: 'ok',
                    text: 'Alterações locais reaplicadas sem perda de dados. Sincronização em curso.',
                  });
                } catch (err: any) {
                  setFeedback({ type: 'err', text: err.message });
                } finally {
                  setResolvingConflict(false);
                }
              }}
              className="px-3 py-1.5 font-semibold bg-orange-600 hover:bg-orange-700 text-white rounded-md"
            >
              Preservar Alterações Locais
            </button>
          </div>
        </div>
      )}

      {/* Returned / Review note banner */}
      {inspection.review_note && (
        <div
          className={`p-4 border rounded-lg text-sm flex items-start gap-3 ${
            inspection.status === 'devolvida' || inspection.status === 'rejeitada'
              ? 'bg-amber-50 border-amber-200 text-amber-950'
              : 'bg-neutral-50 border-neutral-200 text-neutral-800'
          }`}
        >
          <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">
              {inspection.status === 'devolvida'
                ? 'Devolvida para correcção'
                : inspection.status === 'rejeitada'
                ? 'Ficha rejeitada'
                : 'Nota de validação'}
              {inspection.reviewer_name ? ` · ${inspection.reviewer_name}` : ''}
            </p>
            <p className="mt-0.5">{inspection.review_note}</p>
          </div>
        </div>
      )}

      {!isEditable && (
        <div className="p-3.5 bg-neutral-100 border border-neutral-200 rounded-md text-xs text-neutral-700 flex items-center gap-2">
          <Lock className="w-4 h-4 text-neutral-500 shrink-0" />
          <span>
            Modo de consulta apenas ({STATUS_LABELS[inspection.status]}). Documentos submetidos ou aprovados são protegidos
            contra alterações silenciosas.
          </span>
        </div>
      )}

      {feedback && (
        <div
          className={`p-3.5 border rounded-md text-sm flex items-center gap-2.5 ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          {feedback.type === 'ok' ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertTriangle className="w-4 h-4 shrink-0" />}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Supervisor / Admin Review Panel */}
      {(canReview || (currentUser.role === 'admin' && inspection.status === 'aprovada')) && (
        <div className="bg-white border border-neutral-200 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-sm font-bold text-neutral-950">Painel de Validação Técnica e Aprovação</h2>
            <span className="text-xs text-neutral-500">Perfil: {currentUser.role.toUpperCase()}</span>
          </div>
          <textarea
            rows={2}
            value={reviewNote}
            onChange={(e) => setReviewNote(e.target.value)}
            placeholder="Insira observações técnicas, justificação para devolução ou parecer de aprovação..."
            className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-md"
          />
          <div className="flex flex-wrap items-center gap-2">
            {inspection.status !== 'aprovada' && (
              <>
                {inspection.status !== 'em_analise' && (
                  <button
                    type="button"
                    disabled={reviewing}
                    onClick={() => handleReviewAction('start_review')}
                    className="px-3.5 py-2 text-xs font-semibold text-neutral-900 bg-neutral-100 hover:bg-neutral-200 rounded-md"
                  >
                    Assumir Em Análise
                  </button>
                )}
                {(currentUser.permissions.can_review_inspection || currentUser.role === 'admin') && (
                  <button
                    type="button"
                    disabled={reviewing}
                    onClick={() => handleReviewAction('return')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-amber-900 bg-amber-100 hover:bg-amber-200 rounded-md"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Devolver para Correcção
                  </button>
                )}
                {currentUser.role === 'supervisor' && currentUser.permissions.can_forward_to_admin && (
                  <button
                    type="button"
                    disabled={reviewing}
                    onClick={() => handleReviewAction('forward_admin')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-neutral-900 bg-neutral-200 hover:bg-neutral-300 rounded-md"
                  >
                    <Forward className="w-3.5 h-3.5" />
                    Encaminhar para Administração
                  </button>
                )}
                {(currentUser.permissions.can_approve_inspection || currentUser.role === 'admin') && (
                  <button
                    type="button"
                    disabled={reviewing}
                    onClick={() => handleReviewAction('approve')}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-md"
                  >
                    <Check className="w-3.5 h-3.5" />
                    Aprovar Ficha e Aplicar Carimbo
                  </button>
                )}
                {(currentUser.permissions.can_reject_inspection || currentUser.role === 'admin') && (
                  <button
                    type="button"
                    disabled={reviewing}
                    onClick={() => handleReviewAction('reject')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 rounded-md"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    Rejeitar
                  </button>
                )}
              </>
            )}
            {currentUser.role === 'admin' && inspection.status === 'aprovada' && (
              <button
                type="button"
                disabled={reviewing}
                onClick={() => handleReviewAction('archive')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-neutral-950 hover:bg-neutral-800 rounded-md"
              >
                <Archive className="w-3.5 h-3.5" />
                Arquivar Documento
              </button>
            )}
          </div>
        </div>
      )}

      {/* Version History Drawer */}
      {showHistory && (
        <div className="bg-white border border-neutral-200 rounded-lg p-5 space-y-3">
          <h3 className="font-display text-sm font-bold text-neutral-950">Histórico de Versões do Documento</h3>
          <div className="divide-y divide-neutral-200 text-xs">
            {(inspection.versions ?? []).map((v) => (
              <div key={v.id} className="py-2.5 flex items-center justify-between gap-4">
                <div>
                  <span className="font-mono font-bold text-neutral-950">v{v.version}</span>
                  <span className="mx-2 text-neutral-400">·</span>
                  <span className="text-neutral-800">{v.change_reason}</span>
                </div>
                <div className="text-neutral-500 font-mono whitespace-nowrap">
                  {v.created_by_name} · {new Date(v.created_at).toLocaleString('pt-PT')}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Main Stepper + Section Form */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Stepper Sidebar */}
        <aside className="lg:col-span-3 bg-white border border-neutral-200 rounded-lg p-2 flex lg:flex-col overflow-x-auto gap-1">
          {STEPS.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setActiveStep(s.id)}
              className={`text-left px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                activeStep === s.id
                  ? 'bg-neutral-950 text-white font-semibold'
                  : 'text-neutral-700 hover:bg-neutral-100'
              }`}
            >
              {s.short}
            </button>
          ))}
        </aside>

        {/* Active Section Panel */}
        <section className="lg:col-span-9 bg-white border border-neutral-200 rounded-lg p-6 space-y-6">
          <div className="pb-3 border-b border-neutral-200 flex items-center justify-between gap-4">
            <h2 className="font-display text-lg font-bold text-neutral-950">
              {STEPS.find((s) => s.id === activeStep)?.title}
            </h2>
            <span className="text-xs font-mono text-neutral-500">Passo {activeStep} de {STEPS.length}</span>
          </div>

          {/* SECÇÃO 1 */}
          {activeStep === 1 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
              <div>
                <label className="block text-xs font-semibold text-neutral-700 mb-1">Condomínio</label>
                <input
                  type="text"
                  disabled={!isEditable}
                  value={formData.sec1.condominium}
                  onChange={(e) =>
                    updateForm((p) => ({ ...p, sec1: { ...p.sec1, condominium: e.target.value } }))
                  }
                  className="w-full px-3 py-2 border border-neutral-300 rounded-md disabled:bg-neutral-100"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-neutral-700 mb-1">Número da casa *</label>
                <input
                  type="text"
                  disabled={!isEditable}
                  value={formData.sec1.houseNumber}
                  onChange={(e) =>
                    updateForm((p) => ({ ...p, sec1: { ...p.sec1, houseNumber: e.target.value } }))
                  }
                  placeholder="Ex.: Casa 42 / Lote B"
                  className="w-full px-3 py-2 border border-neutral-300 rounded-md disabled:bg-neutral-100"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-neutral-700 mb-1">Rua / Avenida *</label>
                <input
                  type="text"
                  disabled={!isEditable}
                  value={formData.sec1.street}
                  onChange={(e) => updateForm((p) => ({ ...p, sec1: { ...p.sec1, street: e.target.value } }))}
                  placeholder="Ex.: Rua das Acácias"
                  className="w-full px-3 py-2 border border-neutral-300 rounded-md disabled:bg-neutral-100"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-neutral-700 mb-1">Data da vistoria *</label>
                <input
                  type="date"
                  disabled={!isEditable}
                  value={formData.sec1.inspectionDate}
                  onChange={(e) =>
                    updateForm((p) => ({ ...p, sec1: { ...p.sec1, inspectionDate: e.target.value } }))
                  }
                  className="w-full px-3 py-2 border border-neutral-300 rounded-md disabled:bg-neutral-100"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-neutral-700 mb-1">
                  Técnico responsável (preenchido automaticamente)
                </label>
                <input
                  type="text"
                  disabled
                  value={formData.sec1.technicianName}
                  className="w-full px-3 py-2 border border-neutral-200 bg-neutral-100 text-neutral-700 rounded-md"
                />
              </div>
            </div>
          )}

          {/* SECÇÃO 2 */}
          {activeStep === 2 && (
            <div className="space-y-5 text-sm">
              <div>
                <label className="block text-xs font-semibold text-neutral-700 mb-2">Tipo de residência *</label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {['Moradia térrea', '1.º andar', '2 pisos', 'Edifício com mais de 2 pisos', 'Outro'].map((opt) => (
                    <label
                      key={opt}
                      className={`flex items-center gap-2 p-3 border rounded-md cursor-pointer ${
                        formData.sec2.residenceType === opt
                          ? 'border-orange-600 bg-orange-50 font-semibold text-neutral-950'
                          : 'border-neutral-200 hover:bg-neutral-50'
                      }`}
                    >
                      <input
                        type="radio"
                        name="residenceType"
                        disabled={!isEditable}
                        checked={formData.sec2.residenceType === opt}
                        onChange={() =>
                          updateForm((p) => ({ ...p, sec2: { ...p.sec2, residenceType: opt } }))
                        }
                        className="text-orange-600 focus:ring-orange-600"
                      />
                      <span className="text-xs">{opt}</span>
                    </label>
                  ))}
                </div>
                {formData.sec2.residenceType === 'Outro' && (
                  <input
                    type="text"
                    disabled={!isEditable}
                    value={formData.sec2.residenceTypeOther}
                    onChange={(e) =>
                      updateForm((p) => ({ ...p, sec2: { ...p.sec2, residenceTypeOther: e.target.value } }))
                    }
                    placeholder="Especifique o tipo de residência"
                    className="mt-2.5 w-full px-3 py-2 border border-neutral-300 rounded-md"
                  />
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-neutral-700 mb-1">Número de pisos *</label>
                  <input
                    type="number"
                    min="1"
                    disabled={!isEditable}
                    value={formData.sec2.floors}
                    onChange={(e) => updateForm((p) => ({ ...p, sec2: { ...p.sec2, floors: e.target.value } }))}
                    className="w-full px-3 py-2 border border-neutral-300 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-neutral-700 mb-1">Altura aproximada (m)</label>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    disabled={!isEditable}
                    value={formData.sec2.approxHeightM}
                    onChange={(e) =>
                      updateForm((p) => ({ ...p, sec2: { ...p.sec2, approxHeightM: e.target.value } }))
                    }
                    className="w-full px-3 py-2 border border-neutral-300 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-neutral-700 mb-1">Número de fachadas</label>
                  <input
                    type="number"
                    min="1"
                    disabled={!isEditable}
                    value={formData.sec2.facadesCount}
                    onChange={(e) =>
                      updateForm((p) => ({ ...p, sec2: { ...p.sec2, facadesCount: e.target.value } }))
                    }
                    className="w-full px-3 py-2 border border-neutral-300 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-neutral-700 mb-1">Área de pintura (m²) *</label>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    disabled={!isEditable}
                    value={formData.sec2.paintAreaSqm}
                    onChange={(e) =>
                      updateForm((p) => ({ ...p, sec2: { ...p.sec2, paintAreaSqm: e.target.value } }))
                    }
                    className="w-full px-3 py-2 border border-neutral-300 rounded-md font-mono"
                  />
                </div>
              </div>
            </div>
          )}

          {/* SECÇÃO 3 */}
          {activeStep === 3 && (
            <div className="space-y-6 text-sm">
              <div>
                <p className="text-xs font-semibold text-neutral-700 mb-2">Tabela de Avaliação dos Elementos</p>
                <div className="border border-neutral-200 rounded-md overflow-hidden">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-neutral-50 border-b border-neutral-200 text-xs font-semibold text-neutral-700">
                        <th className="py-2.5 px-4">Elemento Avaliado</th>
                        <th className="py-2.5 px-4 text-center">Bom</th>
                        <th className="py-2.5 px-4 text-center">Razoável</th>
                        <th className="py-2.5 px-4 text-center">Mau</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-200 text-xs">
                      {PAINT_ELEMENTS.map((el) => (
                        <tr key={el.key} className="hover:bg-neutral-50">
                          <td className="py-2.5 px-4 font-medium text-neutral-900">{el.label}</td>
                          {(['Bom', 'Razoável', 'Mau'] as PaintRating[]).map((rating) => (
                            <td key={rating} className="py-2.5 px-4 text-center">
                              <input
                                type="radio"
                                name={`eval-${el.key}`}
                                disabled={!isEditable}
                                checked={formData.sec3.elements[el.key] === rating}
                                onChange={() =>
                                  updateForm((p) => ({
                                    ...p,
                                    sec3: {
                                      ...p.sec3,
                                      elements: { ...p.sec3.elements, [el.key]: rating },
                                    },
                                  }))
                                }
                                className="text-orange-600 focus:ring-orange-600 cursor-pointer"
                              />
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div>
                <p className="text-xs font-semibold text-neutral-700 mb-2">Problemas identificados</p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {PROBLEMS_LIST.map((item) => (
                    <label
                      key={item}
                      className="flex items-center gap-2 p-2.5 border border-neutral-200 rounded-md text-xs cursor-pointer hover:bg-neutral-50"
                    >
                      <input
                        type="checkbox"
                        disabled={!isEditable}
                        checked={formData.sec3.problems.includes(item)}
                        onChange={() =>
                          updateForm((p) => ({
                            ...p,
                            sec3: { ...p.sec3, problems: toggleArrayValue(p.sec3.problems, item) },
                          }))
                        }
                        className="rounded border-neutral-300 text-orange-600"
                      />
                      <span>{item}</span>
                    </label>
                  ))}
                </div>
                {formData.sec3.problems.includes('Outros') && (
                  <input
                    type="text"
                    disabled={!isEditable}
                    value={formData.sec3.problemsOther}
                    onChange={(e) =>
                      updateForm((p) => ({ ...p, sec3: { ...p.sec3, problemsOther: e.target.value } }))
                    }
                    placeholder="Descreva outros problemas identificados"
                    className="mt-2.5 w-full px-3 py-2 border border-neutral-300 rounded-md"
                  />
                )}
              </div>

              <div>
                <p className="text-xs font-semibold text-neutral-700 mb-2">Estado geral *</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {['Bom', 'Pequenos reparos', 'Preparação profunda', 'Remoção da tinta antiga'].map((opt) => (
                    <label
                      key={opt}
                      className={`flex items-center gap-2 p-3 border rounded-md cursor-pointer text-xs ${
                        formData.sec3.generalState === opt
                          ? 'border-orange-600 bg-orange-50 font-semibold'
                          : 'border-neutral-200'
                      }`}
                    >
                      <input
                        type="radio"
                        name="generalState"
                        disabled={!isEditable}
                        checked={formData.sec3.generalState === opt}
                        onChange={() =>
                          updateForm((p) => ({ ...p, sec3: { ...p.sec3, generalState: opt } }))
                        }
                        className="text-orange-600"
                      />
                      <span>{opt}</span>
                    </label>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* SECÇÃO 4 */}
          {activeStep === 4 && (
            <div className="space-y-5 text-sm">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-neutral-700 mb-1">Espaço para montagem *</label>
                  <select
                    disabled={!isEditable}
                    value={formData.sec4.assemblySpace}
                    onChange={(e) =>
                      updateForm((p) => ({ ...p, sec4: { ...p.sec4, assemblySpace: e.target.value } }))
                    }
                    className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white"
                  >
                    <option value="">Seleccionar...</option>
                    <option value="Sim">Sim</option>
                    <option value="Não">Não</option>
                    <option value="Parcialmente">Parcialmente</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-neutral-700 mb-1">Acesso à residência *</label>
                  <select
                    disabled={!isEditable}
                    value={formData.sec4.residenceAccess}
                    onChange={(e) =>
                      updateForm((p) => ({ ...p, sec4: { ...p.sec4, residenceAccess: e.target.value } }))
                    }
                    className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white"
                  >
                    <option value="">Seleccionar...</option>
                    <option value="Fácil">Fácil</option>
                    <option value="Condicionado">Condicionado</option>
                    <option value="Difícil">Difícil</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-neutral-700 mb-1">Necessidade de andaimes *</label>
                  <select
                    disabled={!isEditable}
                    value={formData.sec4.scaffoldNeeded}
                    onChange={(e) =>
                      updateForm((p) => ({ ...p, sec4: { ...p.sec4, scaffoldNeeded: e.target.value } }))
                    }
                    className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white"
                  >
                    <option value="">Seleccionar...</option>
                    <option value="Sim">Sim</option>
                    <option value="Não">Não</option>
                    <option value="Apenas em determinadas zonas">Apenas em determinadas zonas</option>
                  </select>
                </div>
              </div>

              <div>
                <p className="text-xs font-semibold text-neutral-700 mb-2">Tipo de acesso</p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {[
                    'Frente',
                    'Lateral direita',
                    'Lateral esquerda',
                    'Traseira',
                    'Terreno vizinho mediante autorização',
                  ].map((item) => (
                    <label
                      key={item}
                      className="flex items-center gap-2 p-2.5 border border-neutral-200 rounded-md text-xs cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        disabled={!isEditable}
                        checked={formData.sec4.accessTypes.includes(item)}
                        onChange={() =>
                          updateForm((p) => ({
                            ...p,
                            sec4: { ...p.sec4, accessTypes: toggleArrayValue(p.sec4.accessTypes, item) },
                          }))
                        }
                        className="rounded border-neutral-300 text-orange-600"
                      />
                      <span>{item}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div>
                <p className="text-xs font-semibold text-neutral-700 mb-2">Obstáculos</p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {OBSTACLES_LIST.map((item) => (
                    <label
                      key={item}
                      className="flex items-center gap-2 p-2.5 border border-neutral-200 rounded-md text-xs cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        disabled={!isEditable}
                        checked={formData.sec4.obstacles.includes(item)}
                        onChange={() =>
                          updateForm((p) => ({
                            ...p,
                            sec4: { ...p.sec4, obstacles: toggleArrayValue(p.sec4.obstacles, item) },
                          }))
                        }
                        className="rounded border-neutral-300 text-orange-600"
                      />
                      <span>{item}</span>
                    </label>
                  ))}
                </div>
                {formData.sec4.obstacles.includes('Outros') && (
                  <input
                    type="text"
                    disabled={!isEditable}
                    value={formData.sec4.obstaclesOther}
                    onChange={(e) =>
                      updateForm((p) => ({ ...p, sec4: { ...p.sec4, obstaclesOther: e.target.value } }))
                    }
                    placeholder="Especifique outros obstáculos"
                    className="mt-2.5 w-full px-3 py-2 border border-neutral-300 rounded-md"
                  />
                )}
              </div>

              <div>
                <p className="text-xs font-semibold text-neutral-700 mb-2">Equipamento necessário</p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {EQUIPMENT_LIST.map((item) => (
                    <label
                      key={item}
                      className="flex items-center gap-2 p-2.5 border border-neutral-200 rounded-md text-xs cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        disabled={!isEditable}
                        checked={formData.sec4.equipmentNeeded.includes(item)}
                        onChange={() =>
                          updateForm((p) => ({
                            ...p,
                            sec4: { ...p.sec4, equipmentNeeded: toggleArrayValue(p.sec4.equipmentNeeded, item) },
                          }))
                        }
                        className="rounded border-neutral-300 text-orange-600"
                      />
                      <span>{item}</span>
                    </label>
                  ))}
                </div>
                {formData.sec4.equipmentNeeded.includes('Outro') && (
                  <input
                    type="text"
                    disabled={!isEditable}
                    value={formData.sec4.equipmentOther}
                    onChange={(e) =>
                      updateForm((p) => ({ ...p, sec4: { ...p.sec4, equipmentOther: e.target.value } }))
                    }
                    placeholder="Especifique outro equipamento"
                    className="mt-2.5 w-full px-3 py-2 border border-neutral-300 rounded-md"
                  />
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-neutral-700 mb-1">Observações sobre o acesso</label>
                <textarea
                  rows={3}
                  disabled={!isEditable}
                  value={formData.sec4.accessNotes}
                  onChange={(e) =>
                    updateForm((p) => ({ ...p, sec4: { ...p.sec4, accessNotes: e.target.value } }))
                  }
                  className="w-full px-3 py-2 border border-neutral-300 rounded-md"
                />
              </div>
            </div>
          )}

          {/* SECÇÃO 5 */}
          {activeStep === 5 && (
            <div className="space-y-5 text-sm">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-neutral-700 mb-1">Inclinação *</label>
                  <select
                    disabled={!isEditable}
                    value={formData.sec5.slope}
                    onChange={(e) => updateForm((p) => ({ ...p, sec5: { ...p.sec5, slope: e.target.value } }))}
                    className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white"
                  >
                    <option value="">Seleccionar...</option>
                    <option value="Plano">Plano</option>
                    <option value="Ligeiramente inclinado">Ligeiramente inclinado</option>
                    <option value="Moderadamente inclinado">Moderadamente inclinado</option>
                    <option value="Muito inclinado">Muito inclinado</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-neutral-700 mb-1">Estabilidade *</label>
                  <select
                    disabled={!isEditable}
                    value={formData.sec5.stability}
                    onChange={(e) =>
                      updateForm((p) => ({ ...p, sec5: { ...p.sec5, stability: e.target.value } }))
                    }
                    className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white"
                  >
                    <option value="">Seleccionar...</option>
                    <option value="Firme e estável">Firme e estável</option>
                    <option value="Irregular">Irregular</option>
                    <option value="Escorregadio">Escorregadio</option>
                    <option value="Arenoso / solto">Arenoso / solto</option>
                    <option value="Risco de abatimento">Risco de abatimento</option>
                  </select>
                </div>
              </div>

              <div>
                <p className="text-xs font-semibold text-neutral-700 mb-2">Tipo de superfície</p>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {SURFACE_LIST.map((item) => (
                    <label
                      key={item}
                      className="flex items-center gap-2 p-2.5 border border-neutral-200 rounded-md text-xs cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        disabled={!isEditable}
                        checked={formData.sec5.surfaceType.includes(item)}
                        onChange={() =>
                          updateForm((p) => ({
                            ...p,
                            sec5: { ...p.sec5, surfaceType: toggleArrayValue(p.sec5.surfaceType, item) },
                          }))
                        }
                        className="rounded border-neutral-300 text-orange-600"
                      />
                      <span>{item}</span>
                    </label>
                  ))}
                </div>
                {formData.sec5.surfaceType.includes('Outro') && (
                  <input
                    type="text"
                    disabled={!isEditable}
                    value={formData.sec5.surfaceOther}
                    onChange={(e) =>
                      updateForm((p) => ({ ...p, sec5: { ...p.sec5, surfaceOther: e.target.value } }))
                    }
                    placeholder="Especifique outro tipo de superfície"
                    className="mt-2.5 w-full px-3 py-2 border border-neutral-300 rounded-md"
                  />
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-neutral-700 mb-1">Desníveis no terreno</label>
                  <select
                    disabled={!isEditable}
                    value={formData.sec5.terrainUneven}
                    onChange={(e) =>
                      updateForm((p) => ({ ...p, sec5: { ...p.sec5, terrainUneven: e.target.value } }))
                    }
                    className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white"
                  >
                    <option value="">Seleccionar...</option>
                    <option value="Sim">Sim</option>
                    <option value="Não">Não</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-neutral-700 mb-1">Acumulação de água</label>
                  <select
                    disabled={!isEditable}
                    value={formData.sec5.waterAccumulation}
                    onChange={(e) =>
                      updateForm((p) => ({ ...p, sec5: { ...p.sec5, waterAccumulation: e.target.value } }))
                    }
                    className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white"
                  >
                    <option value="">Seleccionar...</option>
                    <option value="Sim">Sim</option>
                    <option value="Não">Não</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-neutral-700 mb-1">
                    Necessidade de preparação / nivelamento
                  </label>
                  <select
                    disabled={!isEditable}
                    value={formData.sec5.levelingNeeded}
                    onChange={(e) =>
                      updateForm((p) => ({ ...p, sec5: { ...p.sec5, levelingNeeded: e.target.value } }))
                    }
                    className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white"
                  >
                    <option value="">Seleccionar...</option>
                    <option value="Sim">Sim</option>
                    <option value="Não">Não</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-neutral-700 mb-1">Observações sobre o terreno</label>
                <textarea
                  rows={3}
                  disabled={!isEditable}
                  value={formData.sec5.terrainNotes}
                  onChange={(e) =>
                    updateForm((p) => ({ ...p, sec5: { ...p.sec5, terrainNotes: e.target.value } }))
                  }
                  className="w-full px-3 py-2 border border-neutral-300 rounded-md"
                />
              </div>
            </div>
          )}

          {/* SECÇÃO 6 */}
          {activeStep === 6 && (
            <div className="space-y-4 text-sm">
              <p className="text-xs text-neutral-600">
                Seleccione todos os trabalhos preparatórios e complementares necessários antes ou durante a pintura:
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {COMPLEMENTARY_WORKS.map((item) => (
                  <label
                    key={item}
                    className="flex items-center gap-2.5 p-3 border border-neutral-200 rounded-md text-xs cursor-pointer hover:bg-neutral-50"
                  >
                    <input
                      type="checkbox"
                      disabled={!isEditable}
                      checked={formData.sec6.complementaryWorks.includes(item)}
                      onChange={() =>
                        updateForm((p) => ({
                          ...p,
                          sec6: {
                            ...p.sec6,
                            complementaryWorks: toggleArrayValue(p.sec6.complementaryWorks, item),
                          },
                        }))
                      }
                      className="rounded border-neutral-300 text-orange-600"
                    />
                    <span>{item}</span>
                  </label>
                ))}
              </div>
              {formData.sec6.complementaryWorks.includes('Outros') && (
                <input
                  type="text"
                  disabled={!isEditable}
                  value={formData.sec6.complementaryOther}
                  onChange={(e) =>
                    updateForm((p) => ({ ...p, sec6: { ...p.sec6, complementaryOther: e.target.value } }))
                  }
                  placeholder="Especifique outros trabalhos complementares"
                  className="w-full px-3 py-2 border border-neutral-300 rounded-md"
                />
              )}
            </div>
          )}

          {/* SECÇÃO 7 */}
          {activeStep === 7 && (
            <div className="space-y-5 text-sm">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {[
                  { key: 'storageSpace', label: 'Espaço para armazenamento de materiais' },
                  { key: 'waterAccess', label: 'Acesso a água' },
                  { key: 'electricAccess', label: 'Acesso à energia eléctrica' },
                  { key: 'supportParking', label: 'Estacionamento para viatura de apoio' },
                ].map((f) => (
                  <div key={f.key}>
                    <label className="block text-xs font-semibold text-neutral-700 mb-1">{f.label}</label>
                    <select
                      disabled={!isEditable}
                      value={(formData.sec7 as any)[f.key]}
                      onChange={(e) =>
                        updateForm((p) => ({ ...p, sec7: { ...p.sec7, [f.key]: e.target.value } }))
                      }
                      className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white"
                    >
                      <option value="">Seleccionar...</option>
                      <option value="Sim">Sim</option>
                      <option value="Não">Não</option>
                    </select>
                  </div>
                ))}
              </div>

              <div>
                <label className="block text-xs font-semibold text-neutral-700 mb-1">
                  Riscos identificados para os trabalhadores *
                </label>
                <select
                  disabled={!isEditable}
                  value={formData.sec7.workerRisks}
                  onChange={(e) =>
                    updateForm((p) => ({ ...p, sec7: { ...p.sec7, workerRisks: e.target.value } }))
                  }
                  className="w-full sm:w-64 px-3 py-2 border border-neutral-300 rounded-md bg-white"
                >
                  <option value="">Seleccionar...</option>
                  <option value="Sim">Sim</option>
                  <option value="Não">Não</option>
                </select>
              </div>

              {formData.sec7.workerRisks === 'Sim' && (
                <div>
                  <label className="block text-xs font-semibold text-red-700 mb-1">
                    Descrição dos riscos identificados (campo obrigatório) *
                  </label>
                  <textarea
                    rows={3}
                    required
                    disabled={!isEditable}
                    value={formData.sec7.riskDescription}
                    onChange={(e) =>
                      updateForm((p) => ({ ...p, sec7: { ...p.sec7, riskDescription: e.target.value } }))
                    }
                    placeholder="Descreva os riscos eléctricos, de queda em altura, circulação ou outros perigos..."
                    className="w-full px-3 py-2 border border-red-300 rounded-md focus:ring-2 focus:ring-red-500"
                  />
                </div>
              )}
            </div>
          )}

          {/* SECÇÃO 8 */}
          {activeStep === 8 && (
            <div className="space-y-3 text-sm">
              <label className="block text-xs font-semibold text-neutral-700">
                Informações complementares, recomendações e detalhes técnicos relevantes
              </label>
              <textarea
                rows={8}
                disabled={!isEditable}
                value={formData.sec8.generalObservations}
                onChange={(e) =>
                  updateForm((p) => ({ ...p, sec8: { generalObservations: e.target.value } }))
                }
                placeholder="Registe aqui observações detalhadas sobre prazos, particularidades arquitectónicas, recomendações de segurança ou materiais..."
                className="w-full px-3 py-2.5 border border-neutral-300 rounded-md"
              />
            </div>
          )}

          {/* SECÇÃO 9 */}
          {activeStep === 9 && (
            <div className="space-y-3 text-sm">
              <p className="text-xs text-neutral-600">Seleccione uma ou mais conclusões técnicas da vistoria *:</p>
              <div className="space-y-2.5">
                {CONCLUSIONS_LIST.map((item) => (
                  <label
                    key={item}
                    className={`flex items-center gap-3 p-3.5 border rounded-md text-xs cursor-pointer ${
                      formData.sec9.conclusions.includes(item)
                        ? 'border-orange-600 bg-orange-50 font-semibold text-neutral-950'
                        : 'border-neutral-200 hover:bg-neutral-50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      disabled={!isEditable}
                      checked={formData.sec9.conclusions.includes(item)}
                      onChange={() =>
                        updateForm((p) => ({
                          ...p,
                          sec9: { conclusions: toggleArrayValue(p.sec9.conclusions, item) },
                        }))
                      }
                      className="rounded border-neutral-300 text-orange-600"
                    />
                    <span>{item}</span>
                  </label>
                ))}
              </div>
            </div>
          )}

          {/* SECÇÃO 10: REGISTO FOTOGRÁFICO */}
          {activeStep === 10 && (
            <div className="space-y-6">
              {isEditable && (
                <div className="p-4 bg-neutral-50 border border-neutral-200 rounded-lg space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                    <div>
                      <label className="block text-xs font-semibold text-neutral-700 mb-1">Categoria da Fotografia</label>
                      <select
                        value={photoCategory}
                        onChange={(e) => setPhotoCategory(e.target.value as PhotoCategory)}
                        className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white text-xs"
                      >
                        {(Object.keys(PHOTO_CATEGORY_LABELS) as PhotoCategory[]).map((cat) => (
                          <option key={cat} value={cat}>
                            {PHOTO_CATEGORY_LABELS[cat]}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-neutral-700 mb-1">Legenda descritiva</label>
                      <input
                        type="text"
                        value={photoCaption}
                        onChange={(e) => setPhotoCaption(e.target.value)}
                        placeholder="Ex.: Fissura junto à platibanda norte"
                        className="w-full px-3 py-2 border border-neutral-300 rounded-md text-xs"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <label className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-orange-600 hover:bg-orange-700 rounded-md cursor-pointer">
                      <Camera className="w-4 h-4" />
                      <span>{uploadingPhoto ? 'A enviar...' : 'Capturar com Câmara'}</span>
                      <input
                        type="file"
                        accept="image/*"
                        capture="environment"
                        disabled={uploadingPhoto}
                        className="hidden"
                        onChange={(e) => handlePhotoUpload(e.target.files)}
                      />
                    </label>
                    <label className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-neutral-900 bg-white border border-neutral-300 hover:bg-neutral-100 rounded-md cursor-pointer">
                      <Upload className="w-4 h-4" />
                      <span>Anexar do Dispositivo</span>
                      <input
                        type="file"
                        accept="image/*"
                        multiple
                        disabled={uploadingPhoto}
                        className="hidden"
                        onChange={(e) => handlePhotoUpload(e.target.files)}
                      />
                    </label>
                  </div>
                </div>
              )}

              {(inspection.photos?.length ?? 0) === 0 ? (
                <div className="p-8 border border-dashed border-neutral-300 rounded-lg text-center text-sm text-neutral-500">
                  Nenhuma fotografia anexada ainda a esta ficha.
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {inspection.photos!.map((photo) => (
                    <div key={photo.id} className="border border-neutral-200 rounded-lg overflow-hidden bg-white">
                      <AuthImage
                        fileId={photo.file_id}
                        alt={photo.caption || PHOTO_CATEGORY_LABELS[photo.category]}
                        className="w-full h-48 object-cover bg-neutral-100"
                      />
                      <div className="p-3.5 space-y-2">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-semibold text-orange-600">
                            {PHOTO_CATEGORY_LABELS[photo.category]}
                          </span>
                          <span className="font-mono text-neutral-500 tabular-nums">
                            {new Date(photo.captured_at).toLocaleString('pt-PT')}
                          </span>
                        </div>
                        {isEditable ? (
                          <div className="flex items-center gap-2">
                            <input
                              type="text"
                              defaultValue={photo.caption}
                              onBlur={(e) => {
                                if (e.target.value !== photo.caption) {
                                  handleUpdatePhotoMeta(photo.id, e.target.value, photo.category);
                                }
                              }}
                              placeholder="Inserir legenda..."
                              className="flex-1 px-2.5 py-1.5 text-xs border border-neutral-300 rounded"
                            />
                            <button
                              type="button"
                              onClick={() => handleRemovePhoto(photo.id)}
                              className="p-1.5 text-red-600 hover:bg-red-50 rounded"
                              title="Remover fotografia (ficheiro original preservado)"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        ) : (
                          <p className="text-xs text-neutral-800">{photo.caption || 'Sem legenda'}</p>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* PASSO 11: ASSINATURA, CARIMBO E SUBMISSÃO */}
          {activeStep === 11 && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {/* Technician Signature Box */}
                <div className="border border-neutral-200 rounded-lg p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="font-display text-sm font-bold text-neutral-950">Assinatura do Técnico</h3>
                    {inspection.signature_file_id && (
                      <span className="text-xs font-semibold text-emerald-700">Aplicada</span>
                    )}
                  </div>

                  {inspection.signature_file_id ? (
                    <div className="border border-neutral-200 bg-neutral-50 rounded-md p-3 flex items-center justify-center">
                      <AuthImage
                        fileId={inspection.signature_file_id}
                        alt="Assinatura aplicada"
                        className="max-h-24 object-contain"
                      />
                    </div>
                  ) : (
                    <div className="border border-dashed border-neutral-300 rounded-md p-6 text-center text-xs text-neutral-500">
                      Nenhuma assinatura aplicada ainda.
                    </div>
                  )}

                  {isEditable && (
                    <div className="space-y-3 pt-2 border-t border-neutral-200">
                      <div className="flex items-center gap-1 p-1 bg-neutral-100 rounded-md">
                        <button
                          type="button"
                          onClick={() => setSigTab('saved')}
                          className={`flex-1 py-1.5 text-xs font-semibold rounded ${
                            sigTab === 'saved' ? 'bg-white text-neutral-950 shadow-sm' : 'text-neutral-600'
                          }`}
                        >
                          Assinatura Aprovada
                        </button>
                        {(currentUser.permissions.can_draw_signature || currentUser.role === 'admin') && (
                          <button
                            type="button"
                            onClick={() => setSigTab('manual')}
                            className={`flex-1 py-1.5 text-xs font-semibold rounded ${
                              sigTab === 'manual' ? 'bg-white text-neutral-950 shadow-sm' : 'text-neutral-600'
                            }`}
                          >
                            Assinar no Ecrã
                          </button>
                        )}
                      </div>

                      {sigTab === 'saved' ? (
                        approvedSignature ? (
                          <div className="space-y-3">
                            <div className="p-2 bg-neutral-50 border border-neutral-200 rounded flex justify-center">
                              <AuthImage
                                fileId={approvedSignature.file_id}
                                alt="Assinatura aprovada do perfil"
                                className="max-h-16 object-contain"
                              />
                            </div>
                            <button
                              type="button"
                              disabled={saving}
                              onClick={handleApplyApprovedSignature}
                              className="w-full py-2 px-4 text-xs font-semibold text-white bg-neutral-950 hover:bg-neutral-800 rounded-md"
                            >
                              Inserir Assinatura Aprovada na Ficha
                            </button>
                          </div>
                        ) : (
                          <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded p-3">
                            Não possui assinatura aprovada no seu perfil. Pode registá-la no módulo «Assinaturas» ou usar a
                            opção «Assinar no Ecrã».
                          </p>
                        )
                      ) : (
                        <SignatureCanvasPad
                          confirmLabel="Inserir Assinatura Manual"
                          onConfirm={handleApplyManualSignature}
                        />
                      )}
                    </div>
                  )}
                </div>

                {/* Institutional Stamp Box */}
                <div className="border border-neutral-200 rounded-lg p-5 space-y-4">
                  <h3 className="font-display text-sm font-bold text-neutral-950">Carimbo Institucional</h3>
                  {inspection.stamp_file_id ? (
                    <div className="space-y-2">
                      <div className="border border-neutral-200 bg-neutral-50 rounded-md p-3 flex items-center justify-center">
                        <AuthImage
                          fileId={inspection.stamp_file_id}
                          alt="Carimbo aplicado"
                          className="max-h-24 object-contain"
                        />
                      </div>
                      <p className="text-xs text-neutral-600">
                        {inspection.stamp_entity} (v{inspection.stamp_version}) · Aplicado na aprovação final.
                      </p>
                    </div>
                  ) : activeStamp ? (
                    <div className="space-y-2">
                      <div className="border border-neutral-200 bg-neutral-50 rounded-md p-3 flex items-center justify-center opacity-60">
                        <AuthImage
                          fileId={activeStamp.file_id}
                          alt="Pré-visualização do carimbo activo"
                          className="max-h-20 object-contain"
                        />
                      </div>
                      <p className="text-xs text-neutral-600">
                        O carimbo oficial ({activeStamp.entity_name} · v{activeStamp.version}) será inserido automaticamente
                        aquando da aprovação final.
                      </p>
                    </div>
                  ) : (
                    <p className="text-xs text-neutral-500">
                      Nenhum carimbo institucional aprovado pelo Administrador até ao momento.
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Step navigation footer */}
          <div className="pt-4 border-t border-neutral-200 flex items-center justify-between gap-4">
            <button
              type="button"
              disabled={activeStep === 1}
              onClick={() => setActiveStep((s) => Math.max(1, s - 1))}
              className="px-4 py-2 text-xs font-medium text-neutral-700 bg-neutral-100 hover:bg-neutral-200 disabled:opacity-40 rounded-md"
            >
              Secção Anterior
            </button>
            <div className="flex items-center gap-2">
              {activeStep < STEPS.length ? (
                <button
                  type="button"
                  onClick={() => setActiveStep((s) => Math.min(STEPS.length, s + 1))}
                  className="px-4 py-2 text-xs font-semibold text-white bg-neutral-950 hover:bg-neutral-800 rounded-md"
                >
                  Próxima Secção
                </button>
              ) : (
                isEditable && (
                  <button
                    type="button"
                    onClick={() => setConfirmSubmitOpen(true)}
                    className="inline-flex items-center gap-1.5 px-5 py-2 text-xs font-semibold text-white bg-orange-600 hover:bg-orange-700 rounded-md"
                  >
                    <Send className="w-3.5 h-3.5" />
                    Submeter para Aprovação
                  </button>
                )
              )}
            </div>
          </div>
        </section>
      </div>

      {/* Confirmation Modal for Submission */}
      {confirmSubmitOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white border border-neutral-200 rounded-xl max-w-md w-full p-6 space-y-4">
            <h3 className="font-display text-lg font-bold text-neutral-950">Confirmar Submissão da Ficha</h3>
            <p className="text-sm text-neutral-600">
              Após a submissão, a ficha será bloqueada para edição e encaminhada para análise técnica do supervisor ou
              administrador. Deseja prosseguir?
            </p>
            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setConfirmSubmitOpen(false)}
                className="px-4 py-2 text-xs font-medium text-neutral-700 bg-neutral-100 hover:bg-neutral-200 rounded-md"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleFinalSubmit}
                className="px-4 py-2 text-xs font-semibold text-white bg-orange-600 hover:bg-orange-700 rounded-md"
              >
                Confirmar e Submeter
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modal for New Version */}
      {confirmNewVersionOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white border border-neutral-200 rounded-xl max-w-md w-full p-6 space-y-4">
            <h3 className="font-display text-lg font-bold text-neutral-950">Criar Nova Versão do Documento</h3>
            <p className="text-sm text-neutral-600">
              O histórico da versão actual (v{inspection.version}) será integralmente preservado. Indique o motivo da nova
              revisão:
            </p>
            <input
              type="text"
              value={newVersionReason}
              onChange={(e) => setNewVersionReason(e.target.value)}
              placeholder="Ex.: Actualização da área de pintura após aditamento"
              className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-md"
            />
            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setConfirmNewVersionOpen(false)}
                className="px-4 py-2 text-xs font-medium text-neutral-700 bg-neutral-100 hover:bg-neutral-200 rounded-md"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleCreateNewVersion}
                className="px-4 py-2 text-xs font-semibold text-white bg-neutral-950 hover:bg-neutral-800 rounded-md"
              >
                Abrir Versão v{inspection.version + 1}
              </button>
            </div>
          </div>
        </div>
      )}

      {pdfModalOpen && (
        <InspectionDocumentModal inspection={inspection} onClose={() => setPdfModalOpen(false)} />
      )}
    </div>
  );
}
