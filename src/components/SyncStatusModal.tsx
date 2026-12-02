import { useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Cloud,
  CloudOff,
  GitMerge,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { apiFetch, setAuthToken } from '../lib/api.ts';
import { getActiveVaultEmail, registerOnlineSessionVault } from '../lib/offlineVault.ts';
import {
  resolveConflictApplyLocalOverLatest,
  resolveConflictUseServer,
  runSyncCycle,
  type SyncEngineSnapshot,
} from '../lib/syncEngine.ts';
import type { SyncEngineVisualStatus, UserRecord } from '../types/vistoria.ts';

export const SYNC_STATUS_META: Record<
  SyncEngineVisualStatus,
  { label: string; description: string; dotClass: string; badgeClass: string }
> = {
  online: {
    label: 'Online',
    description: 'Ligado ao servidor central',
    dotClass: 'bg-emerald-500',
    badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
  offline: {
    label: 'Offline',
    description: 'Sem ligação à Internet (dados encriptados localmente)',
    dotClass: 'bg-amber-500',
    badgeClass: 'bg-amber-50 text-amber-900 border-amber-200',
  },
  pending: {
    label: 'Pendente',
    description: 'Aguarda sincronização automática com o servidor',
    dotClass: 'bg-orange-500',
    badgeClass: 'bg-orange-50 text-orange-800 border-orange-200',
  },
  syncing: {
    label: 'A sincronizar',
    description: 'Transferência em curso para o servidor',
    dotClass: 'bg-blue-600 animate-pulse',
    badgeClass: 'bg-blue-50 text-blue-800 border-blue-200',
  },
  synced: {
    label: 'Sincronizado',
    description: 'Dados confirmados no servidor',
    dotClass: 'bg-emerald-600',
    badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
  error: {
    label: 'Erro',
    description: 'Sincronização não concluída (dados locais preservados)',
    dotClass: 'bg-red-600',
    badgeClass: 'bg-red-50 text-red-800 border-red-200',
  },
};

const MUTATION_LABELS: Record<string, string> = {
  create_inspection: 'Criar nova ficha',
  update_inspection: 'Guardar alterações do formulário / assinatura',
  add_photo: 'Enviar fotografia de campo',
  update_photo: 'Actualizar legenda/categoria de foto',
  remove_photo: 'Remover fotografia',
  submit_inspection: 'Submeter ficha para validação',
};

interface SyncStatusIndicatorProps {
  snapshot: SyncEngineSnapshot;
  onClick: () => void;
}

export function SyncStatusIndicator({ snapshot, onClick }: SyncStatusIndicatorProps) {
  const meta = SYNC_STATUS_META[snapshot.visualStatus];

  return (
    <button
      type="button"
      onClick={onClick}
      title={meta.description}
      className={`inline-flex items-center gap-2 px-2.5 py-1.5 text-xs font-semibold border rounded-md transition-colors whitespace-nowrap ${meta.badgeClass}`}
    >
      <span className={`w-2 h-2 rounded-full shrink-0 ${meta.dotClass}`} />
      <span>{meta.label}</span>
      {snapshot.pendingCount > 0 && (
        <span className="font-mono text-[11px] px-1.5 py-0.2 bg-white/80 rounded border border-current/20 tabular-nums">
          {snapshot.pendingCount}
        </span>
      )}
    </button>
  );
}

interface SyncStatusModalProps {
  snapshot: SyncEngineSnapshot;
  currentUser: UserRecord;
  onClose: () => void;
  onWorkspaceSynced: () => void;
}

export function SyncStatusModal({
  snapshot,
  currentUser,
  onClose,
  onWorkspaceSynced,
}: SyncStatusModalProps) {
  const meta = SYNC_STATUS_META[snapshot.visualStatus];
  const [reauthPassword, setReauthPassword] = useState('');
  const [reauthError, setReauthError] = useState<string | null>(null);
  const [reauthLoading, setReauthLoading] = useState(false);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  const conflictedItems = snapshot.queue.filter((q) => q.status === 'conflict');
  const seenConflictIds = new Set<string>();
  const uniqueConflicts = conflictedItems.filter((item) => {
    if (seenConflictIds.has(item.inspectionId)) return false;
    seenConflictIds.add(item.inspectionId);
    return true;
  });

  const handleReauthSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setReauthError(null);
    setReauthLoading(true);
    try {
      const email = getActiveVaultEmail() || currentUser.email;
      const res = await apiFetch('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password: reauthPassword }),
      });
      setAuthToken(res.token);
      await registerOnlineSessionVault(email, reauthPassword, {
        user: res.user,
        approvedSignature: null,
        activeStamp: null,
      });
      setReauthPassword('');
      await runSyncCycle();
      onWorkspaceSynced();
    } catch (err: any) {
      setReauthError(err.message);
    } finally {
      setReauthLoading(false);
    }
  };

  const handleManualSync = async () => {
    setActionMessage(null);
    await runSyncCycle();
    onWorkspaceSynced();
  };

  const handleResolveUseServer = async (inspectionId: string) => {
    setResolvingId(inspectionId);
    setActionMessage(null);
    try {
      await resolveConflictUseServer(inspectionId);
      setActionMessage('Conflito resolvido: foi adoptada a versão confirmada no servidor.');
      onWorkspaceSynced();
    } catch (err: any) {
      setActionMessage(err.message);
    } finally {
      setResolvingId(null);
    }
  };

  const handleResolveKeepLocal = async (inspectionId: string) => {
    setResolvingId(inspectionId);
    setActionMessage(null);
    try {
      await resolveConflictApplyLocalOverLatest(inspectionId);
      setActionMessage('Conflito resolvido sem perda de dados: alterações locais aplicadas/preservadas.');
      onWorkspaceSynced();
    } catch (err: any) {
      setActionMessage(err.message);
    } finally {
      setResolvingId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4">
      <div className="bg-white border border-neutral-200 rounded-xl max-w-3xl w-full max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-neutral-200 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            {snapshot.connectivity === 'online' ? (
              <Cloud className="w-5 h-5 text-emerald-600 shrink-0" />
            ) : (
              <CloudOff className="w-5 h-5 text-amber-600 shrink-0" />
            )}
            <div>
              <h3 className="font-display text-base font-bold text-neutral-950">
                Estado de Ligação e Sincronização Offline-First
              </h3>
              <p className="text-xs text-neutral-600 flex items-center gap-1.5 mt-0.5">
                <Lock className="w-3 h-3 text-neutral-500" />
                Armazenamento local protegido por encriptação AES-256-GCM
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 text-neutral-500 hover:text-neutral-900">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-6 text-sm">
          {/* Current Status Banner */}
          <div className={`p-4 border rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${meta.badgeClass}`}>
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <span className={`w-2.5 h-2.5 rounded-full ${meta.dotClass}`} />
                <span className="font-display font-bold text-sm">{meta.label}</span>
              </div>
              <p className="text-xs opacity-90">{meta.description}</p>
              {snapshot.lastSyncAt && (
                <p className="text-[11px] font-mono opacity-80">
                  Última confirmação do servidor: {new Date(snapshot.lastSyncAt).toLocaleString('pt-PT')}
                </p>
              )}
              {snapshot.lastError && (
                <p className="text-xs font-medium text-red-800 mt-1">Último aviso: {snapshot.lastError}</p>
              )}
            </div>

            <button
              type="button"
              disabled={snapshot.connectivity === 'offline' || snapshot.isSyncing || snapshot.needsReauthForSync}
              onClick={handleManualSync}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-neutral-950 hover:bg-neutral-800 disabled:opacity-45 rounded-md shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${snapshot.isSyncing ? 'animate-spin' : ''}`} />
              {snapshot.isSyncing ? 'A sincronizar...' : 'Sincronizar Agora'}
            </button>
          </div>

          {/* 6-State Legend */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
            {(Object.keys(SYNC_STATUS_META) as SyncEngineVisualStatus[]).map((key) => {
              const item = SYNC_STATUS_META[key];
              const isCurrent = snapshot.visualStatus === key;
              return (
                <div
                  key={key}
                  className={`p-2.5 rounded-md border ${
                    isCurrent ? 'border-neutral-950 bg-neutral-50' : 'border-neutral-200 bg-white opacity-75'
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-semibold text-neutral-950">
                    <span className={`w-2 h-2 rounded-full ${item.dotClass}`} />
                    <span>{item.label}</span>
                  </div>
                  <p className="text-[11px] text-neutral-600 mt-0.5">{item.description}</p>
                </div>
              );
            })}
          </div>

          {actionMessage && (
            <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-md text-xs text-emerald-900 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
              <span>{actionMessage}</span>
            </div>
          )}

          {/* Re-auth prompt if started offline and now online */}
          {snapshot.needsReauthForSync && (
            <form
              onSubmit={handleReauthSubmit}
              className="p-4 bg-orange-50 border border-orange-200 rounded-lg space-y-3"
            >
              <div className="flex items-start gap-2.5">
                <KeyRound className="w-4 h-4 text-orange-600 mt-0.5 shrink-0" />
                <div>
                  <p className="text-xs font-bold text-neutral-950">
                    Ligação restabelecida — confirme a sua palavra-passe para enviar os dados pendentes
                  </p>
                  <p className="text-xs text-neutral-700 mt-0.5">
                    Iniciou a sessão offline. Por segurança, confirme a palavra-passe para emitir o token de sessão no
                    servidor e concluir a sincronização automática.
                  </p>
                </div>
              </div>
              {reauthError && <p className="text-xs text-red-700 font-medium">{reauthError}</p>}
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="password"
                  required
                  value={reauthPassword}
                  onChange={(e) => setReauthPassword(e.target.value)}
                  placeholder="Palavra-passe institucional"
                  className="flex-1 px-3 py-2 text-xs bg-white border border-neutral-300 rounded-md"
                />
                <button
                  type="submit"
                  disabled={reauthLoading}
                  className="px-4 py-2 text-xs font-semibold text-white bg-orange-600 hover:bg-orange-700 rounded-md"
                >
                  {reauthLoading ? 'A validar...' : 'Validar e Sincronizar'}
                </button>
              </div>
            </form>
          )}

          {/* Conflict Resolution Cards */}
          {uniqueConflicts.length > 0 && (
            <div className="space-y-3">
              <h4 className="font-display text-sm font-bold text-red-900 flex items-center gap-2">
                <GitMerge className="w-4 h-4 text-red-600" />
                Conflitos de Versão Detectados ({uniqueConflicts.length})
              </h4>
              {uniqueConflicts.map((c) => (
                <div key={c.id} className="p-4 border border-red-200 bg-red-50/60 rounded-lg space-y-3 text-xs">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="font-bold text-neutral-950">
                        {c.serverInspection?.inspection_number || c.inspectionId}
                      </p>
                      <p className="text-red-800 mt-0.5">{c.lastError}</p>
                      {c.serverInspection && (
                        <p className="text-neutral-600 mt-1 font-mono">
                          Servidor: v{c.serverInspection.version} · Estado: {c.serverInspection.status} · Actualizado em{' '}
                          {new Date(c.serverInspection.updated_at).toLocaleString('pt-PT')}
                        </p>
                      )}
                    </div>
                    <AlertTriangle className="w-5 h-5 text-red-600 shrink-0" />
                  </div>

                  <p className="text-neutral-700">
                    Para proteger a integridade documental, os dados do servidor não foram substituídos silenciosamente e
                    os seus dados locais continuam preservados. Escolha como proceder:
                  </p>

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={resolvingId === c.inspectionId}
                      onClick={() => handleResolveUseServer(c.inspectionId)}
                      className="px-3 py-1.5 text-xs font-semibold text-neutral-900 bg-white hover:bg-neutral-100 border border-neutral-300 rounded-md"
                    >
                      Adoptar Versão do Servidor
                    </button>
                    <button
                      type="button"
                      disabled={resolvingId === c.inspectionId}
                      onClick={() => handleResolveKeepLocal(c.inspectionId)}
                      className="px-3 py-1.5 text-xs font-semibold text-white bg-orange-600 hover:bg-orange-700 rounded-md"
                    >
                      Preservar Alterações Locais (Reaplicar / Nova Versão)
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Pending Queue */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h4 className="font-display text-sm font-bold text-neutral-950 flex items-center gap-2">
                <Clock className="w-4 h-4 text-orange-600" />
                Fila de Alterações Pendentes ({snapshot.queue.length})
              </h4>
            </div>
            {snapshot.queue.length === 0 ? (
              <div className="p-4 border border-neutral-200 bg-neutral-50 rounded-md text-xs text-neutral-600 flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-600" />
                <span>Não existem alterações locais pendentes. Todos os registos confirmados no servidor.</span>
              </div>
            ) : (
              <div className="border border-neutral-200 rounded-lg divide-y divide-neutral-200 text-xs">
                {snapshot.queue.map((q) => (
                  <div key={q.id} className="p-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold text-neutral-950 truncate">
                        {MUTATION_LABELS[q.mutationType] || q.mutationType}
                      </p>
                      <p className="text-neutral-500 font-mono text-[11px] truncate">
                        Ficha: {q.inspectionId} · Tentativas: {q.attempts} ·{' '}
                        {new Date(q.createdAt).toLocaleString('pt-PT')}
                      </p>
                      {q.lastError && <p className="text-red-700 text-[11px] mt-0.5">{q.lastError}</p>}
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded text-[11px] font-semibold shrink-0 ${
                        q.status === 'conflict' || q.status === 'error'
                          ? 'bg-red-100 text-red-800'
                          : q.status === 'syncing'
                          ? 'bg-blue-100 text-blue-800'
                          : 'bg-orange-100 text-orange-800'
                      }`}
                    >
                      {q.status === 'conflict'
                        ? 'Conflito'
                        : q.status === 'error'
                        ? 'Erro'
                        : q.status === 'syncing'
                        ? 'A sincronizar'
                        : 'Pendente'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Local Encrypted Sync History */}
          <div className="space-y-2">
            <h4 className="font-display text-sm font-bold text-neutral-950">
              Histórico Local de Operações e Sincronizações
            </h4>
            {snapshot.history.length === 0 ? (
              <p className="text-xs text-neutral-500">Ainda sem eventos registados nesta sessão local.</p>
            ) : (
              <div className="border border-neutral-200 rounded-lg max-h-52 overflow-y-auto divide-y divide-neutral-100 text-xs">
                {snapshot.history.map((h) => (
                  <div key={h.id} className="px-3.5 py-2.5 flex items-start justify-between gap-3">
                    <div>
                      <p className="font-medium text-neutral-900">{h.details}</p>
                      {h.inspectionNumber && (
                        <p className="text-[11px] font-mono text-neutral-500">{h.inspectionNumber}</p>
                      )}
                    </div>
                    <span className="text-[11px] font-mono text-neutral-400 whitespace-nowrap">
                      {new Date(h.timestamp).toLocaleTimeString('pt-PT')}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
