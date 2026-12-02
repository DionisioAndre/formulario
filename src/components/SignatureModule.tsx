import { useEffect, useState } from 'react';
import {
  Upload,
  PenTool,
  CheckCircle2,
  AlertTriangle,
  ShieldAlert,
  SlidersHorizontal,
  Ban,
  Check,
  XCircle,
} from 'lucide-react';
import { apiFetch, fetchProtectedFileDataUrl, getAuthToken } from '../lib/api.ts';
import { cacheSignatures, getCachedSignatures } from '../lib/offlineVault.ts';
import { analyzeSignatureImage, processGraphicImage } from '../lib/imageProcessing.ts';
import { SignatureCanvasPad } from './SignatureCanvasPad.tsx';
import { AuthImage } from './AuthImage.tsx';
import type { SignatureAnalysis, SignatureRecord, UserRecord } from '../types/vistoria.ts';

interface SignatureModuleProps {
  currentUser: UserRecord;
  onSignatureUpdated: () => void;
}

const SIG_STATUS_LABEL: Record<string, { label: string; color: string }> = {
  pending: { label: 'Aguarda validação administrativa', color: 'text-amber-700' },
  approved: { label: 'Aprovada e activa', color: 'text-emerald-700' },
  rejected: { label: 'Rejeitada', color: 'text-red-700' },
  suspended: { label: 'Suspensa', color: 'text-amber-700' },
  revoked: { label: 'Revogada / Substituída', color: 'text-neutral-500' },
};

export function SignatureModule({ currentUser, onSignatureUpdated }: SignatureModuleProps) {
  const [signatures, setSignatures] = useState<SignatureRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<'my' | 'review'>(currentUser.role === 'admin' ? 'review' : 'my');

  const [inputMode, setInputMode] = useState<'upload' | 'canvas'>('upload');
  const [rawDataUrl, setRawDataUrl] = useState<string | null>(null);
  const [processedDataUrl, setProcessedDataUrl] = useState<string | null>(null);
  const [scale, setScale] = useState(1);
  const [offsetX, setOffsetX] = useState(0);
  const [offsetY, setOffsetY] = useState(0);
  const [removeBg, setRemoveBg] = useState(true);
  const [bgThreshold, setBgThreshold] = useState(220);
  const [contrast, setContrast] = useState(1.2);

  const [analysis, setAnalysis] = useState<SignatureAnalysis | null>(null);
  const [userConfirmed, setUserConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});

  const loadSignatures = async () => {
    setLoading(true);
    try {
      if (!navigator.onLine || !getAuthToken()) {
        const cached = await getCachedSignatures();
        setSignatures(cached);
        return;
      }
      const res = await apiFetch<{ signatures: SignatureRecord[] }>('/api/signatures');
      setSignatures(res.signatures);
      void cacheSignatures(res.signatures);
    } catch (err: any) {
      const cached = await getCachedSignatures();
      if (cached.length > 0) {
        setSignatures(cached);
      } else {
        setFeedback({ type: 'err', text: err.message });
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSignatures();
  }, []);

  // Reprocess image & run quality analysis whenever editor controls change
  useEffect(() => {
    let active = true;
    if (!rawDataUrl) {
      setProcessedDataUrl(null);
      setAnalysis(null);
      return;
    }

    (async () => {
      try {
        const processed = await processGraphicImage({
          dataUrl: rawDataUrl,
          scale,
          offsetX,
          offsetY,
          removeBackground: removeBg,
          bgThreshold,
          contrast,
          targetWidth: 640,
          targetHeight: 220,
        });

        const prevApproved = signatures.find((s) => s.user_id === currentUser.id && s.status === 'approved');
        let prevDataUrl: string | null = null;
        if (prevApproved) {
          try {
            prevDataUrl = await fetchProtectedFileDataUrl(prevApproved.file_id);
          } catch {
            prevDataUrl = null;
          }
        }

        const result = await analyzeSignatureImage(processed, prevDataUrl);
        if (active) {
          setProcessedDataUrl(processed);
          setAnalysis(result);
        }
      } catch {
        // Ignore transient decode error
      }
    })();

    return () => {
      active = false;
    };
  }, [rawDataUrl, scale, offsetX, offsetY, removeBg, bgThreshold, contrast, currentUser.id, signatures]);

  const handleFileUpload = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setRawDataUrl(String(reader.result));
      setScale(1);
      setOffsetX(0);
      setOffsetY(0);
      setUserConfirmed(false);
      setFeedback(null);
    };
    reader.readAsDataURL(file);
  };

  const handleSubmitSignature = async () => {
    if (!processedDataUrl || !analysis) return;
    if (!userConfirmed) {
      setFeedback({ type: 'err', text: 'Confirme a autoria da assinatura antes de submeter.' });
      return;
    }
    setSubmitting(true);
    setFeedback(null);
    try {
      await apiFetch('/api/signatures', {
        method: 'POST',
        body: JSON.stringify({
          dataUrl: processedDataUrl,
          sourceType: inputMode,
          analysis,
          userConfirmed: true,
        }),
      });
      setFeedback({ type: 'ok', text: 'Assinatura submetida com sucesso para validação administrativa.' });
      setRawDataUrl(null);
      setProcessedDataUrl(null);
      setAnalysis(null);
      setUserConfirmed(false);
      await loadSignatures();
      onSignatureUpdated();
    } catch (err: any) {
      setFeedback({ type: 'err', text: err.message });
    } finally {
      setSubmitting(false);
    }
  };

  const handleAdminReview = async (id: string, action: 'approve' | 'reject' | 'suspend' | 'revoke') => {
    setFeedback(null);
    try {
      await apiFetch(`/api/signatures/${id}/review`, {
        method: 'PATCH',
        body: JSON.stringify({ action, reviewNote: reviewNotes[id] ?? '' }),
      });
      setFeedback({ type: 'ok', text: 'Estado da assinatura actualizado com registo em auditoria.' });
      await loadSignatures();
      onSignatureUpdated();
    } catch (err: any) {
      setFeedback({ type: 'err', text: err.message });
    }
  };

  const mySignatures = signatures.filter((s) => s.user_id === currentUser.id);
  const myActiveSignature = mySignatures.find((s) => s.status === 'approved');

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-4 border-b border-neutral-200">
        <div>
          <h1 className="font-display text-2xl font-bold text-neutral-950">Gestão de Assinaturas</h1>
          <p className="text-sm text-neutral-600 mt-0.5">
            Registo, processamento de transparência, análise técnica de legibilidade e validação administrativa.
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-neutral-100 rounded-lg self-start">
          <button
            type="button"
            onClick={() => setTab('my')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
              tab === 'my' ? 'bg-white text-neutral-950 shadow-sm' : 'text-neutral-600 hover:text-neutral-950'
            }`}
          >
            Minha Assinatura
          </button>
          {(currentUser.role === 'admin' || currentUser.role === 'supervisor') && (
            <button
              type="button"
              onClick={() => setTab('review')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                tab === 'review' ? 'bg-white text-neutral-950 shadow-sm' : 'text-neutral-600 hover:text-neutral-950'
              }`}
            >
              Validação e Registos ({signatures.filter((s) => s.status === 'pending').length})
            </button>
          )}
        </div>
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

      {tab === 'my' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Capture & Processing Column */}
          <div className="lg:col-span-7 bg-white border border-neutral-200 rounded-lg p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-display text-base font-bold text-neutral-950">Registar ou Actualizar Assinatura</h2>
              <div className="flex items-center gap-1 p-1 bg-neutral-100 rounded-md">
                <button
                  type="button"
                  onClick={() => setInputMode('upload')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors ${
                    inputMode === 'upload' ? 'bg-white text-neutral-950 shadow-sm' : 'text-neutral-600'
                  }`}
                >
                  <Upload className="w-3.5 h-3.5" />
                  Carregar Imagem
                </button>
                <button
                  type="button"
                  onClick={() => setInputMode('canvas')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors ${
                    inputMode === 'canvas' ? 'bg-white text-neutral-950 shadow-sm' : 'text-neutral-600'
                  }`}
                >
                  <PenTool className="w-3.5 h-3.5" />
                  Assinar no Ecrã
                </button>
              </div>
            </div>

            {inputMode === 'upload' ? (
              <label className="block border border-dashed border-neutral-300 hover:border-orange-500 bg-neutral-50 rounded-lg p-6 text-center cursor-pointer transition-colors">
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => handleFileUpload(e.target.files?.[0])}
                />
                <Upload className="w-6 h-6 mx-auto text-neutral-500 mb-2" />
                <p className="text-sm font-medium text-neutral-900">Seleccione a imagem da assinatura</p>
                <p className="text-xs text-neutral-500 mt-1">
                  Preferencialmente PNG com fundo transparente ou fundo branco uniforme (máx. 10 MB)
                </p>
              </label>
            ) : (
              <SignatureCanvasPad
                onConfirm={(url) => {
                  setRawDataUrl(url);
                  setRemoveBg(false);
                  setContrast(1.1);
                  setScale(1);
                  setOffsetX(0);
                  setOffsetY(0);
                  setUserConfirmed(false);
                }}
              />
            )}

            {processedDataUrl && (
              <div className="space-y-4 pt-4 border-t border-neutral-200">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-neutral-700 flex items-center gap-1.5">
                    <SlidersHorizontal className="w-3.5 h-3.5 text-orange-600" />
                    Pré-visualização e Enquadramento
                  </span>
                  <span className="text-xs text-neutral-500 font-mono">640 × 220 px · PNG transparente</span>
                </div>

                {/* Checkerboard transparency preview */}
                <div
                  className="border border-neutral-300 rounded-md p-3 flex items-center justify-center overflow-hidden"
                  style={{
                    backgroundImage:
                      'linear-gradient(45deg, #f3f4f6 25%, transparent 25%), linear-gradient(-45deg, #f3f4f6 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #f3f4f6 75%), linear-gradient(-45deg, transparent 75%, #f3f4f6 75%)',
                    backgroundSize: '16px 16px',
                    backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px',
                  }}
                >
                  <img src={processedDataUrl} alt="Pré-visualização da assinatura" className="max-h-36 object-contain" />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                  <div>
                    <label className="flex justify-between font-medium text-neutral-700 mb-1">
                      <span>Escala</span>
                      <span className="font-mono">{scale.toFixed(2)}×</span>
                    </label>
                    <input
                      type="range"
                      min="0.5"
                      max="1.8"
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
                  <div>
                    <label className="flex justify-between font-medium text-neutral-700 mb-1">
                      <span>Posição Horizontal</span>
                      <span className="font-mono">{offsetX}px</span>
                    </label>
                    <input
                      type="range"
                      min="-120"
                      max="120"
                      step="4"
                      value={offsetX}
                      onChange={(e) => setOffsetX(Number(e.target.value))}
                      className="w-full accent-orange-600"
                    />
                  </div>
                  <div>
                    <label className="flex justify-between font-medium text-neutral-700 mb-1">
                      <span>Posição Vertical</span>
                      <span className="font-mono">{offsetY}px</span>
                    </label>
                    <input
                      type="range"
                      min="-60"
                      max="60"
                      step="4"
                      value={offsetY}
                      onChange={(e) => setOffsetY(Number(e.target.value))}
                      className="w-full accent-orange-600"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-4 pt-1">
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-neutral-800 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={removeBg}
                      onChange={(e) => setRemoveBg(e.target.checked)}
                      className="rounded border-neutral-300 text-orange-600 focus:ring-orange-600"
                    />
                    Remover fundo claro automaticamente
                  </label>
                  {removeBg && (
                    <div className="flex items-center gap-2 text-xs">
                      <span className="text-neutral-600">Limiar:</span>
                      <input
                        type="range"
                        min="160"
                        max="250"
                        value={bgThreshold}
                        onChange={(e) => setBgThreshold(Number(e.target.value))}
                        className="w-28 accent-orange-600"
                      />
                      <span className="font-mono text-neutral-700">{bgThreshold}</span>
                    </div>
                  )}
                </div>

                {analysis && (
                  <div className="p-4 bg-neutral-50 border border-neutral-200 rounded-md space-y-3">
                    <p className="text-xs font-semibold text-neutral-900">Análise Técnica de Qualidade da Imagem</p>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                      <div>
                        <span className="text-neutral-500 block">Assinatura Visível</span>
                        <span className={`font-semibold ${analysis.hasVisibleSignature ? 'text-emerald-700' : 'text-red-700'}`}>
                          {analysis.hasVisibleSignature ? 'Detectada' : 'Não detectada'} ({analysis.inkCoveragePct}%)
                        </span>
                      </div>
                      <div>
                        <span className="text-neutral-500 block">Nitidez</span>
                        <span className={`font-semibold ${analysis.isBlurry ? 'text-amber-700' : 'text-emerald-700'}`}>
                          {analysis.isBlurry ? 'Desfocada' : 'Adequada'} ({analysis.sharpnessScore})
                        </span>
                      </div>
                      <div>
                        <span className="text-neutral-500 block">Fundo / Transparência</span>
                        <span className="font-semibold text-neutral-900 tabular-nums">
                          {analysis.hasTransparency ? 'Transparente' : 'Opaco'} · {analysis.backgroundUniformityPct}%
                        </span>
                      </div>
                      <div>
                        <span className="text-neutral-500 block">Recorte / Limites</span>
                        <span className={`font-semibold ${analysis.edgeClipped ? 'text-amber-700' : 'text-emerald-700'}`}>
                          {analysis.edgeClipped ? 'Possível corte' : 'Enquadrado'}
                        </span>
                      </div>
                    </div>

                    {analysis.similarityScore !== null && (
                      <div className="text-xs text-neutral-700 pt-1 border-t border-neutral-200">
                        Comparação estrutural com a assinatura anterior aprovada:{' '}
                        <span className="font-mono font-semibold">{analysis.similarityScore}%</span>
                      </div>
                    )}

                    {analysis.warnings.length > 0 && (
                      <ul className="space-y-1 text-xs text-amber-800">
                        {analysis.warnings.map((w, i) => (
                          <li key={i} className="flex items-start gap-1.5">
                            <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                            <span>{w}</span>
                          </li>
                        ))}
                      </ul>
                    )}

                    <div className="p-2.5 bg-white border border-neutral-200 rounded text-xs text-neutral-600 flex items-start gap-2">
                      <ShieldAlert className="w-4 h-4 text-orange-600 shrink-0 mt-0.5" />
                      <span>
                        A análise automática de imagem serve apenas de apoio técnico à qualidade gráfica e não constitui
                        prova definitiva de identidade ou autenticidade manuscrita. A validação final depende da sua
                        confirmação e da aprovação administrativa.
                      </span>
                    </div>
                  </div>
                )}

                <label className="flex items-start gap-2.5 text-xs text-neutral-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={userConfirmed}
                    onChange={(e) => setUserConfirmed(e.target.checked)}
                    className="mt-0.5 rounded border-neutral-300 text-orange-600 focus:ring-orange-600"
                  />
                  <span>
                    Confirmo que esta imagem representa fielmente a minha assinatura habitual e solicito a respectiva
                    validação administrativa.
                  </span>
                </label>

                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={submitting || !userConfirmed || !analysis?.hasVisibleSignature}
                    onClick={handleSubmitSignature}
                    className="px-5 py-2.5 text-xs font-semibold text-white bg-orange-600 hover:bg-orange-700 disabled:opacity-40 rounded-md transition-colors"
                  >
                    {submitting ? 'A submeter...' : 'Submeter Assinatura para Aprovação'}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Current Active Signature & History */}
          <div className="lg:col-span-5 space-y-6">
            <div className="bg-white border border-neutral-200 rounded-lg p-6 space-y-4">
              <h2 className="font-display text-base font-bold text-neutral-950">Assinatura Activa no Perfil</h2>
              {myActiveSignature ? (
                <div className="space-y-3">
                  <div className="border border-neutral-200 bg-neutral-50 rounded-md p-4 flex items-center justify-center">
                    <AuthImage
                      fileId={myActiveSignature.file_id}
                      alt="Assinatura aprovada"
                      className="max-h-28 object-contain"
                    />
                  </div>
                  <div className="flex items-center justify-between text-xs text-neutral-600">
                    <span className="font-medium text-emerald-700">Aprovada e pronta para fichas</span>
                    <span className="font-mono">
                      {new Date(myActiveSignature.reviewed_at || myActiveSignature.created_at).toLocaleDateString('pt-PT')}
                    </span>
                  </div>
                </div>
              ) : (
                <p className="text-sm text-neutral-500">
                  Ainda não possui uma assinatura aprovada. Submeta a sua assinatura ao lado para validação do
                  administrador.
                </p>
              )}
            </div>

            <div className="bg-white border border-neutral-200 rounded-lg p-6 space-y-3">
              <h3 className="font-display text-sm font-bold text-neutral-950">Histórico das Minhas Submissões</h3>
              {loading ? (
                <p className="text-xs text-neutral-500">A carregar...</p>
              ) : mySignatures.length === 0 ? (
                <p className="text-xs text-neutral-500">Nenhuma submissão registada.</p>
              ) : (
                <div className="divide-y divide-neutral-200">
                  {mySignatures.map((sig) => (
                    <div key={sig.id} className="py-3 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <AuthImage
                          fileId={sig.file_id}
                          alt="Amostra de assinatura"
                          className="w-20 h-10 object-contain bg-neutral-50 border border-neutral-200 rounded shrink-0"
                        />
                        <div className="min-w-0">
                          <p className={`text-xs font-semibold ${SIG_STATUS_LABEL[sig.status]?.color ?? 'text-neutral-700'}`}>
                            {SIG_STATUS_LABEL[sig.status]?.label ?? sig.status}
                          </p>
                          <p className="text-xs text-neutral-500 truncate">
                            {sig.source_type === 'canvas' ? 'Desenho no ecrã' : 'Imagem carregada'} ·{' '}
                            {new Date(sig.created_at).toLocaleDateString('pt-PT')}
                          </p>
                          {sig.review_note && <p className="text-xs text-neutral-600 mt-0.5">Nota: {sig.review_note}</p>}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {tab === 'review' && (
        <div className="bg-white border border-neutral-200 rounded-lg overflow-hidden">
          <div className="px-6 py-4 border-b border-neutral-200 flex items-center justify-between">
            <h2 className="font-display text-base font-bold text-neutral-950">
              Assinaturas de Funcionários ({signatures.length})
            </h2>
          </div>

          {loading ? (
            <div className="p-8 text-center text-sm text-neutral-500">A carregar registos...</div>
          ) : signatures.length === 0 ? (
            <div className="p-8 text-center text-sm text-neutral-500">Nenhuma assinatura submetida até ao momento.</div>
          ) : (
            <div className="divide-y divide-neutral-200">
              {signatures.map((sig) => (
                <div key={sig.id} className="p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
                  <div className="flex flex-col sm:flex-row sm:items-center gap-4">
                    <div className="w-48 h-20 border border-neutral-200 bg-neutral-50 rounded-md p-2 flex items-center justify-center shrink-0">
                      <AuthImage fileId={sig.file_id} alt={sig.user_name || 'Assinatura'} className="max-h-16 object-contain" />
                    </div>
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <span className="font-semibold text-neutral-950">{sig.user_name}</span>
                        <span className="text-neutral-400">·</span>
                        <span className="text-xs text-neutral-600">{sig.user_department || 'Equipa Técnica'}</span>
                      </div>
                      <p className={`text-xs font-semibold ${SIG_STATUS_LABEL[sig.status]?.color}`}>
                        {SIG_STATUS_LABEL[sig.status]?.label}
                      </p>
                      <div className="flex flex-wrap items-center gap-3 text-xs text-neutral-500 tabular-nums">
                        <span>Origem: {sig.source_type === 'canvas' ? 'Ecrã' : 'Ficheiro'}</span>
                        <span>·</span>
                        <span>Resolução: {sig.analysis?.width ?? 0}×{sig.analysis?.height ?? 0}</span>
                        <span>·</span>
                        <span>Nitidez: {sig.analysis?.sharpnessScore ?? 0}</span>
                        {sig.analysis?.similarityScore !== null && sig.analysis?.similarityScore !== undefined && (
                          <>
                            <span>·</span>
                            <span>Semelhança anterior: {sig.analysis.similarityScore}%</span>
                          </>
                        )}
                      </div>
                      {sig.analysis?.warnings?.length > 0 && (
                        <p className="text-xs text-amber-700">Alertas técnicos: {sig.analysis.warnings.join(' ')}</p>
                      )}
                    </div>
                  </div>

                  {currentUser.role === 'admin' && (
                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
                      <input
                        type="text"
                        value={reviewNotes[sig.id] ?? ''}
                        onChange={(e) => setReviewNotes((prev) => ({ ...prev, [sig.id]: e.target.value }))}
                        placeholder="Observação administrativa (opcional)"
                        className="px-3 py-1.5 text-xs border border-neutral-300 rounded-md w-full sm:w-52"
                      />
                      <div className="flex items-center gap-1.5">
                        {sig.status !== 'approved' && (
                          <button
                            type="button"
                            onClick={() => handleAdminReview(sig.id, 'approve')}
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-md whitespace-nowrap"
                          >
                            <Check className="w-3.5 h-3.5" />
                            Aprovar
                          </button>
                        )}
                        {sig.status === 'pending' && (
                          <button
                            type="button"
                            onClick={() => handleAdminReview(sig.id, 'reject')}
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 rounded-md whitespace-nowrap"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            Rejeitar
                          </button>
                        )}
                        {sig.status === 'approved' && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleAdminReview(sig.id, 'suspend')}
                              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-amber-800 bg-amber-100 hover:bg-amber-200 rounded-md whitespace-nowrap"
                            >
                              Suspender
                            </button>
                            <button
                              type="button"
                              onClick={() => handleAdminReview(sig.id, 'revoke')}
                              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-red-800 bg-red-100 hover:bg-red-200 rounded-md whitespace-nowrap"
                            >
                              <Ban className="w-3.5 h-3.5" />
                              Revogar
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
