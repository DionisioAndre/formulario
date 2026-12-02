import { useEffect, useState, type FormEvent } from 'react';
import {
  UserPlus,
  Edit3,
  KeyRound,
  CheckCircle2,
  AlertTriangle,
  X,
  Upload,
} from 'lucide-react';
import { apiFetch, getAuthToken } from '../lib/api.ts';
import { cacheUsersList, getCachedUsersList } from '../lib/offlineVault.ts';
import { compressPhotoFile } from '../lib/imageProcessing.ts';
import { AuthImage } from './AuthImage.tsx';
import {
  DEFAULT_PERMISSIONS,
  ROLE_LABELS,
  type UserPermissions,
  type UserRecord,
  type UserRole,
  type UserStatus,
} from '../types/vistoria.ts';

interface UserManagementModuleProps {
  currentUser: UserRecord;
}

const PERMISSION_LABELS: { key: keyof UserPermissions; label: string }[] = [
  { key: 'can_create_inspection', label: 'Criar fichas de vistoria' },
  { key: 'can_submit_inspection', label: 'Submeter fichas para aprovação' },
  { key: 'can_use_saved_signature', label: 'Utilizar assinatura aprovada do perfil' },
  { key: 'can_draw_signature', label: 'Assinar manualmente no ecrã' },
  { key: 'can_review_inspection', label: 'Analisar e devolver fichas' },
  { key: 'can_approve_inspection', label: 'Aprovar fichas' },
  { key: 'can_reject_inspection', label: 'Rejeitar fichas' },
  { key: 'can_forward_to_admin', label: 'Encaminhar para aprovação final' },
  { key: 'can_export_pdf', label: 'Gerar e exportar PDF' },
  { key: 'can_manage_users', label: 'Gerir utilizadores' },
  { key: 'can_manage_stamps', label: 'Gerir carimbo institucional' },
  { key: 'can_manage_templates', label: 'Configurar modelos de fichas' },
];

const STATUS_BADGE: Record<UserStatus, { label: string; cls: string }> = {
  active: { label: 'Activo', cls: 'text-emerald-700' },
  suspended: { label: 'Suspenso', cls: 'text-amber-700' },
  inactive: { label: 'Desactivado', cls: 'text-red-700' },
};

export function UserManagementModule({ currentUser }: UserManagementModuleProps) {
  const [users, setUsers] = useState<UserRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<UserRecord | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Form state
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<UserRole>('tecnico');
  const [jobTitle, setJobTitle] = useState('');
  const [department, setDepartment] = useState('');
  const [phone, setPhone] = useState('');
  const [status, setStatus] = useState<UserStatus>('active');
  const [permissions, setPermissions] = useState<UserPermissions>(DEFAULT_PERMISSIONS.tecnico);
  const [photoDataUrl, setPhotoDataUrl] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const loadUsers = async () => {
    setLoading(true);
    try {
      if (!navigator.onLine || !getAuthToken()) {
        const cached = await getCachedUsersList();
        setUsers(cached);
        return;
      }
      const res = await apiFetch<{ users: UserRecord[] }>('/api/users');
      setUsers(res.users);
      void cacheUsersList(res.users);
    } catch (err: any) {
      const cached = await getCachedUsersList();
      if (cached.length > 0) {
        setUsers(cached);
      } else {
        setFeedback({ type: 'err', text: err.message });
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadUsers();
  }, []);

  const openCreateModal = () => {
    setEditingUser(null);
    setFullName('');
    setEmail('');
    setPassword('');
    setRole('tecnico');
    setJobTitle('Técnico de Campo');
    setDepartment('Operações e Pintura');
    setPhone('');
    setStatus('active');
    setPermissions({ ...DEFAULT_PERMISSIONS.tecnico });
    setPhotoDataUrl(null);
    setModalOpen(true);
  };

  const openEditModal = (u: UserRecord) => {
    setEditingUser(u);
    setFullName(u.full_name);
    setEmail(u.email);
    setPassword('');
    setRole(u.role);
    setJobTitle(u.job_title);
    setDepartment(u.department);
    setPhone(u.phone);
    setStatus(u.status);
    setPermissions({ ...u.permissions });
    setPhotoDataUrl(null);
    setModalOpen(true);
  };

  const handleRoleChange = (nextRole: UserRole) => {
    setRole(nextRole);
    setPermissions({ ...DEFAULT_PERMISSIONS[nextRole] });
  };

  const handlePhotoUpload = async (file: File | undefined) => {
    if (!file) return;
    try {
      const compressed = await compressPhotoFile(file, 400, 0.85);
      setPhotoDataUrl(compressed);
    } catch (err: any) {
      setFeedback({ type: 'err', text: err.message });
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      if (editingUser) {
        await apiFetch(`/api/users/${editingUser.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            full_name: fullName,
            email,
            role,
            job_title: jobTitle,
            department,
            phone,
            status,
            permissions,
            ...(password.trim() ? { newPassword: password.trim() } : {}),
            ...(photoDataUrl ? { photoDataUrl } : {}),
          }),
        });
        setFeedback({ type: 'ok', text: 'Utilizador actualizado com sucesso.' });
      } else {
        await apiFetch('/api/users', {
          method: 'POST',
          body: JSON.stringify({
            full_name: fullName,
            email,
            password,
            role,
            job_title: jobTitle,
            department,
            phone,
            permissions,
            ...(photoDataUrl ? { photoDataUrl } : {}),
          }),
        });
        setFeedback({ type: 'ok', text: 'Novo utilizador criado e activado.' });
      }
      setModalOpen(false);
      await loadUsers();
    } catch (err: any) {
      setFeedback({ type: 'err', text: err.message });
    } finally {
      setSaving(false);
    }
  };

  const handleQuickStatus = async (u: UserRecord, nextStatus: UserStatus) => {
    try {
      await apiFetch(`/api/users/${u.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      await loadUsers();
      setFeedback({ type: 'ok', text: `Conta de ${u.full_name} actualizada para ${STATUS_BADGE[nextStatus].label}.` });
    } catch (err: any) {
      setFeedback({ type: 'err', text: err.message });
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-4 border-b border-neutral-200">
        <div>
          <h1 className="font-display text-2xl font-bold text-neutral-950">Gestão de Utilizadores e Permissões</h1>
          <p className="text-sm text-neutral-600 mt-0.5">
            Cadastro de funcionários, atribuição de perfis, permissões granulares, suspensão e reposição de credenciais.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreateModal}
          className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-orange-600 hover:bg-orange-700 rounded-md transition-colors whitespace-nowrap self-start"
        >
          <UserPlus className="w-4 h-4" />
          Novo Utilizador
        </button>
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

      <div className="bg-white border border-neutral-200 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-neutral-200 bg-neutral-50 text-xs font-semibold text-neutral-600">
                <th className="py-3 px-4">Colaborador</th>
                <th className="py-3 px-4">Perfil</th>
                <th className="py-3 px-4">Função / Departamento</th>
                <th className="py-3 px-4">Contacto</th>
                <th className="py-3 px-4">Estado</th>
                <th className="py-3 px-4 text-right">Acções</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200 text-sm">
              {loading ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-neutral-500">
                    A carregar utilizadores...
                  </td>
                </tr>
              ) : users.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-neutral-500">
                    Nenhum utilizador registado.
                  </td>
                </tr>
              ) : (
                users.map((u) => (
                  <tr key={u.id} className="hover:bg-neutral-50 transition-colors">
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-3">
                        {u.photo_file_id ? (
                          <AuthImage
                            fileId={u.photo_file_id}
                            alt={u.full_name}
                            className="w-9 h-9 rounded-full object-cover border border-neutral-200 shrink-0"
                          />
                        ) : (
                          <div className="w-9 h-9 rounded-full bg-neutral-900 text-white text-xs font-bold flex items-center justify-center shrink-0">
                            {u.full_name
                              .split(' ')
                              .slice(0, 2)
                              .map((p) => p[0])
                              .join('')
                              .toUpperCase()}
                          </div>
                        )}
                        <div className="min-w-0">
                          <p className="font-semibold text-neutral-950 truncate">{u.full_name}</p>
                          <p className="text-xs text-neutral-500 truncate">{u.email}</p>
                          {u.password_reset_requested && (
                            <p className="text-xs font-semibold text-orange-600 flex items-center gap-1 mt-0.5">
                              <KeyRound className="w-3 h-3" />
                              Solicitou recuperação de palavra-passe
                            </p>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-4 text-xs font-medium text-neutral-800 whitespace-nowrap">
                      {ROLE_LABELS[u.role]}
                    </td>
                    <td className="py-3 px-4 text-xs text-neutral-600">
                      <span className="font-medium text-neutral-900 block">{u.job_title || '—'}</span>
                      <span>{u.department || '—'}</span>
                    </td>
                    <td className="py-3 px-4 text-xs text-neutral-600 font-mono">{u.phone || '—'}</td>
                    <td className="py-3 px-4 text-xs font-semibold whitespace-nowrap">
                      <span className={STATUS_BADGE[u.status]?.cls}>{STATUS_BADGE[u.status]?.label}</span>
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => openEditModal(u)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-neutral-800 bg-neutral-100 hover:bg-neutral-200 rounded transition-colors"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          Editar
                        </button>
                        {u.id !== currentUser.id && u.status === 'active' && (
                          <button
                            type="button"
                            onClick={() => handleQuickStatus(u, 'suspended')}
                            className="px-2.5 py-1.5 text-xs font-medium text-amber-800 bg-amber-50 hover:bg-amber-100 rounded transition-colors"
                          >
                            Suspender
                          </button>
                        )}
                        {u.id !== currentUser.id && u.status !== 'active' && (
                          <button
                            type="button"
                            onClick={() => handleQuickStatus(u, 'active')}
                            className="px-2.5 py-1.5 text-xs font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 rounded transition-colors"
                          >
                            Activar
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Create / Edit User Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white border border-neutral-200 rounded-xl w-full max-w-2xl max-h-[90vh] overflow-y-auto">
            <div className="px-6 py-4 border-b border-neutral-200 flex items-center justify-between sticky top-0 bg-white z-10">
              <h2 className="font-display text-lg font-bold text-neutral-950">
                {editingUser ? `Editar Utilizador · ${editingUser.full_name}` : 'Cadastrar Novo Utilizador'}
              </h2>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-1.5 text-neutral-500 hover:text-neutral-900 rounded"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="p-6 space-y-5">
              <div className="flex items-center gap-4">
                <div className="w-16 h-16 rounded-full border border-neutral-200 bg-neutral-100 overflow-hidden flex items-center justify-center shrink-0">
                  {photoDataUrl ? (
                    <img src={photoDataUrl} alt="Fotografia" className="w-full h-full object-cover" />
                  ) : editingUser?.photo_file_id ? (
                    <AuthImage fileId={editingUser.photo_file_id} alt="Fotografia" className="w-full h-full object-cover" />
                  ) : (
                    <span className="text-sm font-bold text-neutral-400">Foto</span>
                  )}
                </div>
                <label className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium text-neutral-800 bg-neutral-100 hover:bg-neutral-200 rounded-md cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  <span>Carregar fotografia</span>
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => handlePhotoUpload(e.target.files?.[0])}
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-neutral-700 mb-1">Nome completo</label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    className="w-full px-3 py-2 border border-neutral-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-700 mb-1">Endereço de e-mail</label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full px-3 py-2 border border-neutral-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-700 mb-1">
                    {editingUser ? 'Nova palavra-passe (deixar vazio para manter)' : 'Palavra-passe inicial'}
                  </label>
                  <input
                    type="password"
                    required={!editingUser}
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={editingUser ? '••••••••' : 'Mín. 6 caracteres'}
                    className="w-full px-3 py-2 border border-neutral-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-700 mb-1">Perfil de Acesso</label>
                  <select
                    value={role}
                    onChange={(e) => handleRoleChange(e.target.value as UserRole)}
                    className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white"
                  >
                    <option value="tecnico">Técnico / Funcionário</option>
                    <option value="supervisor">Supervisor / Validador</option>
                    <option value="admin">Administrador</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-700 mb-1">Estado da Conta</label>
                  <select
                    value={status}
                    onChange={(e) => setStatus(e.target.value as UserStatus)}
                    disabled={editingUser?.id === currentUser.id}
                    className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white disabled:opacity-60"
                  >
                    <option value="active">Activo</option>
                    <option value="suspended">Suspenso</option>
                    <option value="inactive">Desactivado</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-700 mb-1">Função / Cargo</label>
                  <input
                    type="text"
                    value={jobTitle}
                    onChange={(e) => setJobTitle(e.target.value)}
                    className="w-full px-3 py-2 border border-neutral-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-700 mb-1">Departamento</label>
                  <input
                    type="text"
                    value={department}
                    onChange={(e) => setDepartment(e.target.value)}
                    className="w-full px-3 py-2 border border-neutral-300 rounded-md"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-neutral-700 mb-1">Contacto telefónico</label>
                  <input
                    type="text"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="w-full px-3 py-2 border border-neutral-300 rounded-md"
                  />
                </div>
              </div>

              <div className="pt-4 border-t border-neutral-200 space-y-3">
                <p className="text-xs font-bold text-neutral-900">Permissões Individuais</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {PERMISSION_LABELS.map((item) => (
                    <label
                      key={item.key}
                      className="flex items-center gap-2 text-xs text-neutral-800 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={permissions[item.key]}
                        onChange={(e) =>
                          setPermissions((prev) => ({ ...prev, [item.key]: e.target.checked }))
                        }
                        className="rounded border-neutral-300 text-orange-600 focus:ring-orange-600"
                      />
                      <span>{item.label}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="pt-4 border-t border-neutral-200 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 text-xs font-medium text-neutral-700 bg-neutral-100 hover:bg-neutral-200 rounded-md"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 text-xs font-semibold text-white bg-orange-600 hover:bg-orange-700 rounded-md disabled:opacity-50"
                >
                  {saving ? 'A guardar...' : editingUser ? 'Guardar Alterações' : 'Criar Utilizador'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
