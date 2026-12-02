import { useEffect, useState, type FormEvent } from 'react';
import { Plus, FileText, CheckCircle2, AlertTriangle } from 'lucide-react';
import { apiFetch, getAuthToken } from '../lib/api.ts';
import { cacheTemplates, getCachedTemplates } from '../lib/offlineVault.ts';
import type { TemplateRecord, TemplateSectionDef, UserRecord } from '../types/vistoria.ts';

interface TemplatesModuleProps {
  currentUser: UserRecord;
}

export function TemplatesModule({ currentUser }: TemplatesModuleProps) {
  const [templates, setTemplates] = useState<TemplateRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);

  const [code, setCode] = useState('');
  const [title, setTitle] = useState('');
  const [condominium, setCondominium] = useState('Condomínio Kizomba');
  const [description, setDescription] = useState('');
  const [extraSectionsText, setExtraSectionsText] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const loadTemplates = async () => {
    setLoading(true);
    try {
      if (!navigator.onLine || !getAuthToken()) {
        const cached = await getCachedTemplates();
        setTemplates(cached);
        return;
      }
      const res = await apiFetch<{ templates: TemplateRecord[] }>('/api/templates');
      setTemplates(res.templates);
      void cacheTemplates(res.templates);
    } catch (err: any) {
      const cached = await getCachedTemplates();
      if (cached.length > 0) {
        setTemplates(cached);
      } else {
        setFeedback({ type: 'err', text: err.message });
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadTemplates();
  }, []);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    const baseSections: TemplateSectionDef[] = templates[0]?.sections ?? [];
    const customLines = extraSectionsText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line, idx) => ({
        id: `custom_${idx + 1}`,
        title: line,
        description: 'Secção adicional configurada no modelo.',
        isCore: false,
      }));

    try {
      await apiFetch('/api/templates', {
        method: 'POST',
        body: JSON.stringify({
          code,
          title,
          condominium,
          description,
          sections: [...baseSections, ...customLines],
        }),
      });
      setCode('');
      setTitle('');
      setDescription('');
      setExtraSectionsText('');
      setCreating(false);
      setFeedback({ type: 'ok', text: 'Novo modelo de ficha técnica criado e disponibilizado.' });
      await loadTemplates();
    } catch (err: any) {
      setFeedback({ type: 'err', text: err.message });
    }
  };

  const toggleActive = async (tpl: TemplateRecord) => {
    try {
      await apiFetch(`/api/templates/${tpl.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: !tpl.is_active }),
      });
      await loadTemplates();
    } catch (err: any) {
      setFeedback({ type: 'err', text: err.message });
    }
  };

  const canManage = currentUser.role === 'admin' || currentUser.permissions.can_manage_templates;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-4 border-b border-neutral-200">
        <div>
          <h1 className="font-display text-2xl font-bold text-neutral-950">Modelos de Fichas de Vistoria</h1>
          <p className="text-sm text-neutral-600 mt-0.5">
            Arquitectura extensível para criação de novos modelos de vistorias técnicas sem reconstruir o sistema.
          </p>
        </div>
        {canManage && (
          <button
            type="button"
            onClick={() => setCreating((v) => !v)}
            className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-neutral-950 hover:bg-neutral-800 rounded-md whitespace-nowrap self-start"
          >
            <Plus className="w-4 h-4" />
            {creating ? 'Fechar Formulário' : 'Novo Modelo de Ficha'}
          </button>
        )}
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

      {creating && canManage && (
        <form onSubmit={handleCreate} className="bg-white border border-neutral-200 rounded-lg p-6 space-y-4">
          <h2 className="font-display text-base font-bold text-neutral-950">Configurar Novo Modelo</h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-sm">
            <div>
              <label className="block text-xs font-medium text-neutral-700 mb-1">Código do Modelo</label>
              <input
                type="text"
                required
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="Ex.: FVT-KIZ-02"
                className="w-full px-3 py-2 border border-neutral-300 rounded-md font-mono uppercase"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-neutral-700 mb-1">Título da Ficha</label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Ex.: FICHA DE VISTORIA TÉCNICA — IMPERMEABILIZAÇÃO DE COBERTURAS"
                className="w-full px-3 py-2 border border-neutral-300 rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-neutral-700 mb-1">Condomínio / Entidade</label>
              <input
                type="text"
                required
                value={condominium}
                onChange={(e) => setCondominium(e.target.value)}
                className="w-full px-3 py-2 border border-neutral-300 rounded-md"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-neutral-700 mb-1">Descrição Técnica</label>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full px-3 py-2 border border-neutral-300 rounded-md"
              />
            </div>
            <div className="sm:col-span-3">
              <label className="block text-xs font-medium text-neutral-700 mb-1">
                Secções Adicionais Específicas (uma por linha, além das 10 secções base)
              </label>
              <textarea
                rows={3}
                value={extraSectionsText}
                onChange={(e) => setExtraSectionsText(e.target.value)}
                placeholder="Ex.: Secção 11 — Verificação de Caleiras e Ralos"
                className="w-full px-3 py-2 border border-neutral-300 rounded-md text-sm"
              />
            </div>
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              className="px-5 py-2 text-xs font-semibold text-white bg-orange-600 hover:bg-orange-700 rounded-md"
            >
              Guardar Modelo
            </button>
          </div>
        </form>
      )}

      <div className="space-y-4">
        {loading ? (
          <p className="text-sm text-neutral-500">A carregar modelos...</p>
        ) : (
          templates.map((tpl) => (
            <div key={tpl.id} className="bg-white border border-neutral-200 rounded-lg p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-xs text-neutral-500">
                    <FileText className="w-3.5 h-3.5 text-orange-600" />
                    <span className="font-mono font-semibold text-neutral-900">{tpl.code}</span>
                    <span>·</span>
                    <span>{tpl.condominium}</span>
                    <span>·</span>
                    <span className={tpl.is_active ? 'text-emerald-700 font-semibold' : 'text-neutral-500'}>
                      {tpl.is_active ? 'Activo' : 'Inactivo'}
                    </span>
                  </div>
                  <h3 className="font-display text-base font-bold text-neutral-950">{tpl.title}</h3>
                  <p className="text-sm text-neutral-600">{tpl.description}</p>
                </div>
                {canManage && tpl.code !== 'FVT-KIZ-01' && (
                  <button
                    type="button"
                    onClick={() => toggleActive(tpl)}
                    className="px-3 py-1.5 text-xs font-medium text-neutral-800 bg-neutral-100 hover:bg-neutral-200 rounded-md shrink-0"
                  >
                    {tpl.is_active ? 'Desactivar' : 'Activar'}
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2 pt-3 border-t border-neutral-100">
                {tpl.sections.map((sec) => (
                  <div key={sec.id} className="p-2.5 bg-neutral-50 border border-neutral-200 rounded text-xs">
                    <p className="font-semibold text-neutral-900 truncate" title={sec.title}>
                      {sec.title}
                    </p>
                    <p className="text-neutral-500 truncate mt-0.5" title={sec.description}>
                      {sec.description}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
