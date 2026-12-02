import { useEffect, useState } from 'react';
import { Download, Search, ShieldCheck } from 'lucide-react';
import { apiFetch, getAuthToken } from '../lib/api.ts';
import { cacheAuditLogs, getCachedAuditLogs } from '../lib/offlineVault.ts';
import type { AuditLogRecord, UserRecord } from '../types/vistoria.ts';

interface AuditAndBackupModuleProps {
  currentUser: UserRecord;
}

export function AuditAndBackupModule({ currentUser }: AuditAndBackupModuleProps) {
  const [logs, setLogs] = useState<AuditLogRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    setLoading(true);
    if (!navigator.onLine || !getAuthToken()) {
      getCachedAuditLogs()
        .then(setLogs)
        .finally(() => setLoading(false));
      return;
    }

    apiFetch<{ logs: AuditLogRecord[] }>('/api/audit-logs')
      .then((res) => {
        setLogs(res.logs);
        void cacheAuditLogs(res.logs);
      })
      .catch(async () => {
        const cached = await getCachedAuditLogs();
        setLogs(cached);
      })
      .finally(() => setLoading(false));
  }, []);

  const handleDownloadBackup = async () => {
    setExporting(true);
    try {
      const backup = await apiFetch('/api/admin/backup');
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `sivt-gest-nwayami-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setExporting(false);
    }
  };

  const filtered = logs.filter((l) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      l.user_name.toLowerCase().includes(q) ||
      l.action.toLowerCase().includes(q) ||
      l.details.toLowerCase().includes(q) ||
      l.entity_type.toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-4 border-b border-neutral-200">
        <div>
          <h1 className="font-display text-2xl font-bold text-neutral-950">Auditoria, Rastreabilidade e Cópias de Segurança</h1>
          <p className="text-sm text-neutral-600 mt-0.5">
            Registo cronológico de todas as operações, aprovações, alterações de versões e exportação de cópia de segurança.
          </p>
        </div>

        {currentUser.role === 'admin' && (
          <button
            type="button"
            disabled={exporting}
            onClick={handleDownloadBackup}
            className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-neutral-950 hover:bg-neutral-800 rounded-md transition-colors whitespace-nowrap self-start disabled:opacity-50"
          >
            <Download className="w-4 h-4 text-orange-500" />
            {exporting ? 'A exportar...' : 'Exportar Cópia de Segurança (JSON)'}
          </button>
        )}
      </div>

      <div className="bg-white border border-neutral-200 rounded-lg p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filtrar por utilizador, acção ou detalhe..."
            className="w-full pl-9 pr-3 py-2 text-sm border border-neutral-300 rounded-md"
          />
        </div>
        <div className="flex items-center gap-2 text-xs text-neutral-500">
          <ShieldCheck className="w-4 h-4 text-orange-600" />
          <span className="tabular-nums">{filtered.length} registos apresentados</span>
        </div>
      </div>

      <div className="bg-white border border-neutral-200 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-neutral-200 bg-neutral-50 text-xs font-semibold text-neutral-600">
                <th className="py-3 px-4">Data / Hora</th>
                <th className="py-3 px-4">Utilizador</th>
                <th className="py-3 px-4">Operação</th>
                <th className="py-3 px-4">Entidade</th>
                <th className="py-3 px-4">Detalhes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200 text-xs">
              {loading ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-neutral-500">
                    A carregar histórico de auditoria...
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-neutral-500">
                    Sem registos encontrados.
                  </td>
                </tr>
              ) : (
                filtered.map((log) => (
                  <tr key={log.id} className="hover:bg-neutral-50">
                    <td className="py-2.5 px-4 font-mono text-neutral-600 whitespace-nowrap tabular-nums">
                      {new Date(log.created_at).toLocaleString('pt-PT')}
                    </td>
                    <td className="py-2.5 px-4 font-medium text-neutral-900 whitespace-nowrap">{log.user_name}</td>
                    <td className="py-2.5 px-4 font-mono font-semibold text-neutral-800 whitespace-nowrap">{log.action}</td>
                    <td className="py-2.5 px-4 text-neutral-600 whitespace-nowrap">{log.entity_type}</td>
                    <td className="py-2.5 px-4 text-neutral-700">{log.details}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
