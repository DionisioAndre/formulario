import { useEffect, useState } from 'react';
import { Upload, Stamp, CheckCircle2, AlertTriangle, Check, Ban, Archive } from 'lucide-react';
import { apiFetch, getAuthToken } from '../lib/api.ts';
import { cacheStamps, getCachedStamps } from '../lib/offlineVault.ts';
import { processGraphicImage } from '../lib/imageProcessing.ts';
import { AuthImage } from './AuthImage.tsx';
import type { StampRecord, UserRecord } from '../types/vistoria.ts';

interface StampModuleProps {
  currentUser: UserRecord;
}

const STAMP_STATUS: Record<string, { label: string; color: string }> = {
  pending: { label: 'Pendente de aprovação', color: 'text-amber-700' },
  approved: { label: 'Aprovado e em vigor', color: 'text-emerald-700' },
  suspended: { label: 'Suspenso', color: 'text-red-700' },
  archived: { label: 'Arquivado (versão anterior)', color: 'text-neutral-500' },
};

export function StampModule({ currentUser }: StampModuleProps) {
  const [stamps, setStamps] = useState<StampRecord[]>([]);
  const [loading, setLoading] = useState(true);

  const [rawDataUrl, setRawDataUrl] = useState<string | null>(null);
  const [processedDataUrl, setProcessedDataUrl] = useState<string | null>(null);
  const [scale, setScale] = useState(1);
  const [removeBg, setRemoveBg] = useState(true);
  const [bgThreshold, setBgThreshold] = useState(225);
  const [contrast, setContrast] = useState(1.2);
  const [entityName, setEntityName] = useState('N.WAYAMI — Direcção Técnica');
  const [usageScope, setUsageScope] = useState('Fichas de Vistoria Técnica e Documentos Oficiais Aprovados');

  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const isAdmin = currentUser.role === 'admin';

  const loadStamps = async () => {
    setLoading(true);
    try {
      if (!navigator.onLine || !getAuthToken()) {
        const cached = await getCachedStamps();
        setStamps(cached);
        return;
      }
      const res = await apiFetch<{ stamps: StampRecord[] }>('/api/stamps');
      setStamps(res.stamps);
      void cacheStamps(res.stamps);
    } catch (err: any) {
      const cached = await getCachedStamps();
      if (cached.length > 0) {
        setStamps(cached);
      } else {
        setFeedback({ type: 'err', text: err.message });
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadStamps();
  }, []);

  useEffect(() => {
    let active = true;
    if (!rawDataUrl) {
      setProcessedDataUrl(null);
      return;
    }
    processGraphicImage({
      dataUrl: rawDataUrl,
      scale,
      removeBackground: removeBg,
      bgThreshold,
      contrast,
      targetWidth: 480,
      targetHeight: 280,
    })
      .then((res) => {
        if (active) setProcessedDataUrl(res);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [rawDataUrl, scale, removeBg, bgThreshold, contrast]);

  const handleUploadFile = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setRawDataUrl(String(reader.result));
      setFeedback(null);
    };
    reader.readAsDataURL(file);
  };

  const handleCreateStamp = async () => {
    if (!processedDataUrl) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      await apiFetch('/api/stamps', {
        method: 'POST',
        body: JSON.stringify({
          dataUrl: processedDataUrl,
          entityName,
          usageScope,
        }),
      });
      setRawDataUrl(null);
      setProcessedDataUrl(null);
      setFeedback({
        type: 'ok',
        text: 'Nova versão do carimbo registada. Aprove-a na biblioteca abaixo para a disponibilizar nas fichas.',
      });
      await loadStamps();
    } catch (err: any) {
      setFeedback({ type: 'err', text: err.message });
    } finally {
      setSubmitting(false);
    }
  };

  const handleStatusChange = async (id: string, status: 'approved' | 'suspended' | 'archived') => {
    setFeedback(null);
    try {
      await apiFetch(`/api/stamps/${id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setFeedback({ type: 'ok', text: 'Estado do carimbo institucional actualizado.' });
      await loadStamps();
    } catch (err: any) {
      setFeedback({ type: 'err', text: err.message });
    }
  };

  const activeStamp = stamps.find((s) => s.status === 'approved');

  return (
    <div className="space-y-6">
      <div className="pb-4 border-b border-neutral-200">
        <h1 className="font-display text-2xl font-bold text-neutral-950">Carimbo Institucional</h1>
        <p className="text-sm text-neutral-600 mt-0.5">
          Controlo exclusivo administrativo de versões do carimbo oficial aplicado às fichas aprovadas.
        </p>
      </div>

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

      {/* Current Official Active Stamp */}
      <div className="bg-white border border-neutral-200 rounded-lg p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <p className="text-xs font-semibold text-orange-600">Carimbo Oficial em Vigor</p>
            <h2 className="font-display text-lg font-bold text-neutral-950">
              {activeStamp ? `${activeStamp.entity_name} (Versão ${activeStamp.version})` : 'Nenhum carimbo aprovado'}
            </h2>
            <p className="text-sm text-neutral-600">
              {activeStamp
                ? activeStamp.usage_scope
                : 'O carimbo permanece indisponível nos documentos até que um administrador carregue e aprove uma versão.'}
            </p>
          </div>
          {activeStamp && (
            <div className="w-56 h-28 border border-neutral-200 bg-neutral-50 rounded-md p-2 flex items-center justify-center shrink-0">
              <AuthImage fileId={activeStamp.file_id} alt="Carimbo institucional activo" className="max-h-24 object-contain" />
            </div>
          )}
        </div>
      </div>

      {isAdmin && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Admin Upload & Process */}
          <div className="lg:col-span-6 bg-white border border-neutral-200 rounded-lg p-6 space-y-4">
            <div className="flex items-center gap-2">
              <Stamp className="w-4 h-4 text-orange-600" />
              <h3 className="font-display text-base font-bold text-neutral-950">Carregar Novo Carimbo</h3>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-neutral-700 mb-1">Entidade / Departamento</label>
                <input
                  type="text"
                  value={entityName}
                  onChange={(e) => setEntityName(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-neutral-700 mb-1">Utilização / Finalidade</label>
                <input
                  type="text"
                  value={usageScope}
                  onChange={(e) => setUsageScope(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-md"
                />
              </div>

              <label className="block border border-dashed border-neutral-300 hover:border-orange-500 bg-neutral-50 rounded-lg p-5 text-center cursor-pointer transition-colors">
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => handleUploadFile(e.target.files?.[0])}
                />
                <Upload className="w-5 h-5 mx-auto text-neutral-500 mb-1.5" />
                <p className="text-xs font-semibold text-neutral-900">Seleccionar imagem do carimbo oficial</p>
                <p className="text-xs text-neutral-500 mt-0.5">PNG transparente ou fundo claro</p>
              </label>
            </div>

            {processedDataUrl && (
              <div className="space-y-4 pt-3 border-t border-neutral-200">
                <div
                  className="border border-neutral-300 rounded-md p-3 flex items-center justify-center"
                  style={{
                    backgroundImage:
                      'linear-gradient(45deg, #f3f4f6 25%, transparent 25%), linear-gradient(-45deg, #f3f4f6 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #f3f4f6 75%), linear-gradient(-45deg, transparent 75%, #f3f4f6 75%)',
                    backgroundSize: '16px 16px',
                    backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px',
                  }}
                >
                  <img src={processedDataUrl} alt="Pré-visualização do carimbo" className="max-h-36 object-contain" />
                </div>

                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <label className="flex justify-between font-medium text-neutral-700 mb-1">
                      <span>Escala</span>
                      <span className="font-mono">{scale.toFixed(2)}×</span>
                    </label>
                    <input
                      type="range"
                      min="0.5"
                      max="1.6"
                      step="0.05"
                      value={scale}
                      onChange={(e) => setScale(Number(e.target.value))}
                      className="w-full accent-orange-600"
                    />
                  </div>
                  <div>
                    <label className="flex justify-between font-medium text-neutral-700 mb-1">
                      <span>Contraste</span>
                      <span className="font-mono">{contrast.toFixed(2)}</span>
                    </label>
                    <input
                      type="range"
                      min="0.8"
                      max="2.2"
                      step="0.05"
                      value={contrast}
                      onChange={(e) => setContrast(Number(e.target.value))}
                      className="w-full accent-orange-600"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-4 text-xs">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={removeBg}
                      onChange={(e) => setRemoveBg(e.target.checked)}
                      className="rounded border-neutral-300 text-orange-600"
                    />
                    <span>Remover fundo</span>
                  </label>
                  {removeBg && (
                    <div className="flex items-center gap-2">
                      <span className="text-neutral-600">Limiar:</span>
                      <input
                        type="range"
                        min="160"
                        max="250"
                        value={bgThreshold}
                        onChange={(e) => setBgThreshold(Number(e.target.value))}
                        className="w-24 accent-orange-600"
                      />
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleCreateStamp}
                  className="w-full py-2.5 px-4 text-xs font-semibold text-white bg-neutral-950 hover:bg-neutral-800 rounded-md transition-colors disabled:opacity-50"
                >
                  {submitting ? 'A registar versão...' : 'Guardar Nova Versão (Pendente de Aprovação)'}
                </button>
              </div>
            )}
          </div>

          {/* Version Library */}
          <div className="lg:col-span-6 bg-white border border-neutral-200 rounded-lg p-6 space-y-4">
            <h3 className="font-display text-base font-bold text-neutral-950">Biblioteca e Controlo de Versões</h3>
            {loading ? (
              <p className="text-sm text-neutral-500">A carregar versões...</p>
            ) : stamps.length === 0 ? (
              <p className="text-sm text-neutral-500">Nenhuma versão de carimbo carregada.</p>
            ) : (
              <div className="divide-y divide-neutral-200">
                {stamps.map((stamp) => (
                  <div key={stamp.id} className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="flex items-center gap-3">
                      <div className="w-24 h-16 border border-neutral-200 bg-neutral-50 rounded p-1.5 flex items-center justify-center shrink-0">
                        <AuthImage fileId={stamp.file_id} alt={`Carimbo v${stamp.version}`} className="max-h-12 object-contain" />
                      </div>
                      <div>
                        <p className="text-sm font-semibold text-neutral-950">
                          v{stamp.version} · {stamp.entity_name}
                        </p>
                        <p className={`text-xs font-semibold ${STAMP_STATUS[stamp.status]?.color}`}>
                          {STAMP_STATUS[stamp.status]?.label}
                        </p>
                        <p className="text-xs text-neutral-500 mt-0.5">{stamp.usage_scope}</p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {stamp.status !== 'approved' && (
                        <button
                          type="button"
                          onClick={() => handleStatusChange(stamp.id, 'approved')}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-md"
                        >
                          <Check className="w-3.5 h-3.5" />
                          Aprovar e Activar
                        </button>
                      )}
                      {stamp.status === 'approved' && (
                        <button
                          type="button"
                          onClick={() => handleStatusChange(stamp.id, 'suspended')}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-amber-800 bg-amber-100 hover:bg-amber-200 rounded-md"
                        >
                          <Ban className="w-3.5 h-3.5" />
                          Suspender
                        </button>
                      )}
                      {stamp.status !== 'archived' && stamp.status !== 'approved' && (
                        <button
                          type="button"
                          onClick={() => handleStatusChange(stamp.id, 'archived')}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-neutral-700 bg-neutral-100 hover:bg-neutral-200 rounded-md"
                        >
                          <Archive className="w-3.5 h-3.5" />
                          Arquivar
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
