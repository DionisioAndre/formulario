import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  LayoutDashboard,
  ClipboardList,
  PenTool,
  Stamp,
  Users,
  FileCode2,
  ShieldCheck,
  Bell,
  LogOut,
  Plus,
  Search,
  FileDown,
  Trash2,
  Menu,
  X,
  KeyRound,
  CheckCircle2,
  AlertTriangle,
  Clock,
  RefreshCw,
  GitMerge,
} from 'lucide-react';
import { apiFetch, fetchProtectedFileDataUrl, getAuthToken, setAuthToken } from './lib/api.ts';
import {
  cacheNotifications,
  cacheStats,
  cacheTemplates,
  cacheUsersDirectory,
  clearActiveVaultSession,
  deleteEncryptedInspection,
  deleteSyncQueueItem,
  getAllEncryptedInspections,
  getCachedNotifications,
  getCachedStats,
  getCachedTemplates,
  getCachedUsersDirectory,
  getSyncQueueItems,
  saveEncryptedInspection,
  saveEncryptedInspectionsBatch,
  updateCachedUserContext,
  type CachedUserContext,
} from './lib/offlineVault.ts';
import {
  enqueueCreateInspection,
  getMergedInspectionsFromVault,
  getSyncSnapshot,
  initSyncEngine,
  refreshQueueSnapshot,
  runSyncCycle,
  subscribeInspectionUpdates,
  subscribeSyncState,
  type SyncEngineSnapshot,
} from './lib/syncEngine.ts';
import { BrandMark } from './components/BrandMark.tsx';
import { LoginView } from './components/LoginView.tsx';
import { InspectionForm } from './components/InspectionForm.tsx';
import { InspectionDocumentModal } from './components/InspectionDocumentModal.tsx';
import { SignatureModule } from './components/SignatureModule.tsx';
import { StampModule } from './components/StampModule.tsx';
import { UserManagementModule } from './components/UserManagementModule.tsx';
import { TemplatesModule } from './components/TemplatesModule.tsx';
import { AuditAndBackupModule } from './components/AuditAndBackupModule.tsx';
import { AuthImage } from './components/AuthImage.tsx';
import { PWAInstallButton } from './components/PWAInstallButton.tsx';
import { SyncStatusIndicator, SyncStatusModal } from './components/SyncStatusModal.tsx';
import {
  createEmptyInspectionData,
  ROLE_LABELS,
  STATUS_LABELS,
  type InspectionRecord,
  type InspectionStatus,
  type NotificationRecord,
  type TemplateRecord,
  type UserRecord,
} from './types/vistoria.ts';

type NavSection =
  | 'dashboard'
  | 'inspections'
  | 'signatures'
  | 'stamps'
  | 'users'
  | 'templates'
  | 'audit';

const STATUS_STYLE: Record<InspectionStatus, string> = {
  rascunho: 'text-neutral-600',
  em_preenchimento: 'text-neutral-800',
  submetida: 'text-orange-700',
  em_analise: 'text-amber-700',
  devolvida: 'text-red-700',
  reapresentada: 'text-orange-700',
  aprovada: 'text-emerald-700',
  rejeitada: 'text-red-800',
  arquivada: 'text-neutral-500',
};

export default function App() {
  const [bootLoading, setBootLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState<boolean | null>(null);
  const [authStatusError, setAuthStatusError] = useState<string | null>(null);
  const [checkingAuthStatus, setCheckingAuthStatus] = useState(false);
  const [initialVerifyCode] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('verify');
  });

  const [currentUser, setCurrentUser] = useState<UserRecord | null>(null);
  const [approvedSignature, setApprovedSignature] = useState<{ id: string; file_id: string } | null>(null);
  const [activeStamp, setActiveStamp] = useState<{
    id: string;
    version: number;
    entity_name: string;
    file_id: string;
  } | null>(null);

  const [activeNav, setActiveNav] = useState<NavSection>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Data state
  const [stats, setStats] = useState<any>(null);
  const [inspections, setInspections] = useState<InspectionRecord[]>([]);
  const [templates, setTemplates] = useState<TemplateRecord[]>([]);
  const [usersDir, setUsersDir] = useState<{ id: string; full_name: string; role: string }[]>([]);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [notifOpen, setNotifOpen] = useState(false);

  // Filters
  const [filterStatus, setFilterStatus] = useState<string>('all');
  const [filterTech, setFilterTech] = useState<string>('all');
  const [filterCondo, setFilterCondo] = useState<string>('');
  const [filterSearch, setFilterSearch] = useState<string>('');
  const [filterDateFrom, setFilterDateFrom] = useState<string>('');
  const [filterDateTo, setFilterDateTo] = useState<string>('');

  // Selected inspection or modals
  const [selectedInspection, setSelectedInspection] = useState<InspectionRecord | null>(null);
  const [pdfPreviewInspection, setPdfPreviewInspection] = useState<InspectionRecord | null>(null);
  const [newModalOpen, setNewModalOpen] = useState(false);
  const [selectedTemplateId, setSelectedTemplateId] = useState('tpl_kizomba_pintura_01');
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<InspectionRecord | null>(null);
  const [syncSnap, setSyncSnap] = useState<SyncEngineSnapshot>(getSyncSnapshot);
  const [syncModalOpen, setSyncModalOpen] = useState(false);

  // Password change inside profile modal
  const [currPwd, setCurrPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [pwdFeedback, setPwdFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const checkServerAuthStatus = useCallback(async () => {
    setCheckingAuthStatus(true);
    try {
      const res = await apiFetch<{ needsSetup?: unknown }>('/api/auth/status', {
        cache: 'no-store',
      });
      if (typeof res?.needsSetup !== 'boolean') {
        throw Object.assign(
          new Error('A rota /api/auth/status devolveu uma resposta inválida. Verifique se o servidor API está activo.'),
          { status: 502 }
        );
      }
      setNeedsSetup(res.needsSetup);
      setAuthStatusError(null);
    } catch (err: any) {
      if (!navigator.onLine) {
        // Offline-first fallback: allow unlocking locally cached vault only when genuinely offline
        setNeedsSetup(false);
        setAuthStatusError(null);
      } else {
        setNeedsSetup(null);
        const status = err?.status;
        if (status === 404) {
          setAuthStatusError('Erro 404: A rota /api/auth/status não está disponível neste servidor.');
        } else if (typeof status === 'number' && status >= 500) {
          setAuthStatusError(`Erro ${status}: Falha no servidor ou na base de dados ao consultar /api/auth/status.`);
        } else {
          setAuthStatusError(err?.message || 'Não foi possível comunicar com /api/auth/status.');
        }
      }
    } finally {
      setCheckingAuthStatus(false);
      setBootLoading(false);
    }
  }, []);

  useEffect(() => {
    initSyncEngine();
    const unsubSync = subscribeSyncState(setSyncSnap);
    void checkServerAuthStatus();
    const handleBackOnline = () => {
      if (!getAuthToken()) {
        void checkServerAuthStatus();
      }
    };
    window.addEventListener('online', handleBackOnline);
    return () => {
      unsubSync();
      window.removeEventListener('online', handleBackOnline);
    };
  }, [checkServerAuthStatus]);

  const refreshProfileAndContext = useCallback(async () => {
    if (!currentUser || !navigator.onLine || !getAuthToken()) return;
    try {
      const me = await apiFetch('/api/auth/me');
      setCurrentUser(me.user);
      setApprovedSignature(me.approvedSignature);
      setActiveStamp(me.activeStamp);
      await updateCachedUserContext({
        user: me.user,
        approvedSignature: me.approvedSignature,
        activeStamp: me.activeStamp,
      });
      // Pre-cache approved signature, active stamp & profile photo for offline PDF/forms
      if (me.approvedSignature?.file_id) {
        void fetchProtectedFileDataUrl(me.approvedSignature.file_id).catch(() => {});
      }
      if (me.activeStamp?.file_id) {
        void fetchProtectedFileDataUrl(me.activeStamp.file_id).catch(() => {});
      }
      if (me.user?.photo_file_id) {
        void fetchProtectedFileDataUrl(me.user.photo_file_id).catch(() => {});
      }
    } catch {
      // Ignore offline/transient error
    }
  }, [currentUser?.id]);

  const loadWorkspaceData = useCallback(async () => {
    if (!currentUser) return;

    const loadFromEncryptedVault = async () => {
      const [cachedStats, vaultInspections, cachedTpls, cachedNotifs, cachedUsers] = await Promise.all([
        getCachedStats(),
        getMergedInspectionsFromVault({
          status: filterStatus,
          technicianId: filterTech,
          condominium: filterCondo,
          search: filterSearch,
          dateFrom: filterDateFrom,
          dateTo: filterDateTo,
        }),
        getCachedTemplates(),
        getCachedNotifications(),
        getCachedUsersDirectory(),
      ]);

      // Compute accurate offline KPIs if cachedStats is absent or local edits occurred
      const allLocal = await getAllEncryptedInspections();
      const computedStats =
        currentUser.role === 'tecnico'
          ? {
              totalMine: allLocal.filter((i) => i.technician_id === currentUser.id).length,
              drafts: allLocal.filter(
                (i) => i.technician_id === currentUser.id && ['rascunho', 'em_preenchimento'].includes(i.status)
              ).length,
              submitted: allLocal.filter(
                (i) =>
                  i.technician_id === currentUser.id &&
                  ['submetida', 'em_analise', 'reapresentada'].includes(i.status)
              ).length,
              returned: allLocal.filter(
                (i) => i.technician_id === currentUser.id && i.status === 'devolvida'
              ).length,
              approved: allLocal.filter(
                (i) => i.technician_id === currentUser.id && ['aprovada', 'arquivada'].includes(i.status)
              ).length,
            }
          : cachedStats ?? {
              totalInspections: allLocal.length,
              inProgress: allLocal.filter((i) => ['rascunho', 'em_preenchimento'].includes(i.status)).length,
              submitted: allLocal.filter((i) => ['submetida', 'reapresentada'].includes(i.status)).length,
              pendingApproval: allLocal.filter((i) => ['submetida', 'em_analise', 'reapresentada'].includes(i.status))
                .length,
              approved: allLocal.filter((i) => ['aprovada', 'arquivada'].includes(i.status)).length,
              returned: allLocal.filter((i) => i.status === 'devolvida').length,
              activeEmployees: cachedUsers.length,
              pendingSignatures: 0,
            };

      setStats(computedStats);
      setInspections(vaultInspections);
      if (cachedTpls.length > 0) setTemplates(cachedTpls);
      setNotifications(cachedNotifs);
      setUsersDir(cachedUsers);
    };

    if (!navigator.onLine || !getAuthToken()) {
      await loadFromEncryptedVault();
      return;
    }

    const qs = new URLSearchParams();
    if (filterStatus !== 'all') qs.set('status', filterStatus);
    if (filterTech !== 'all') qs.set('technicianId', filterTech);
    if (filterCondo.trim()) qs.set('condominium', filterCondo.trim());
    if (filterSearch.trim()) qs.set('search', filterSearch.trim());
    if (filterDateFrom) qs.set('dateFrom', filterDateFrom);
    if (filterDateTo) qs.set('dateTo', filterDateTo);

    try {
      const [statsRes, inspRes, tplRes, notifRes, usersRes, queueItems] = await Promise.all([
        apiFetch('/api/dashboard/stats'),
        apiFetch<{ inspections: InspectionRecord[] }>(`/api/inspections?${qs.toString()}`),
        apiFetch<{ templates: TemplateRecord[] }>('/api/templates'),
        apiFetch<{ notifications: NotificationRecord[] }>('/api/notifications'),
        apiFetch<{ users: any[] }>('/api/users'),
        getSyncQueueItems(),
      ]);

      const pendingIds = new Set(queueItems.map((q) => q.inspectionId));
      await saveEncryptedInspectionsBatch(inspRes.inspections, pendingIds);
      await Promise.all([
        cacheStats(statsRes.stats),
        cacheTemplates(tplRes.templates),
        cacheNotifications(notifRes.notifications),
        cacheUsersDirectory(usersRes.users),
      ]);

      // Merge local pending/conflicted inspections with server records so pending work stays visible
      const localAll = await getAllEncryptedInspections();
      const localPendingMap = new Map(
        localAll.filter((i) => pendingIds.has(i.id)).map((i) => [i.id, i])
      );
      const serverIds = new Set<string>();
      const mergedList: InspectionRecord[] = inspRes.inspections.map((srv) => {
        serverIds.add(srv.id);
        return localPendingMap.get(srv.id) ?? { ...srv, _syncState: 'synced', _serverUpdatedAt: srv.updated_at };
      });
      // Include offline-created inspections that haven't reached the server yet
      for (const loc of localPendingMap.values()) {
        if (!serverIds.has(loc.id)) {
          mergedList.unshift(loc);
        }
      }

      setStats(statsRes.stats);
      setInspections(mergedList);
      setTemplates(tplRes.templates);
      setNotifications(notifRes.notifications);
      setUsersDir(usersRes.users);
    } catch {
      await loadFromEncryptedVault();
    }
  }, [currentUser, filterStatus, filterTech, filterCondo, filterSearch, filterDateFrom, filterDateTo]);

  useEffect(() => {
    if (currentUser) {
      void loadWorkspaceData();
      void refreshProfileAndContext();
      void refreshQueueSnapshot();
    }
  }, [currentUser?.id, loadWorkspaceData, refreshProfileAndContext]);

  useEffect(() => {
    return subscribeInspectionUpdates((updated) => {
      if (updated) {
        setSelectedInspection((prev) => (prev && prev.id === updated.id ? updated : prev));
      }
      if (currentUser) {
        void loadWorkspaceData();
      }
    });
  }, [currentUser, loadWorkspaceData]);

  const handleAuthenticated = async (
    user: UserRecord,
    context?: {
      offlineMode?: boolean;
      approvedSignature?: CachedUserContext['approvedSignature'];
      activeStamp?: CachedUserContext['activeStamp'];
    }
  ) => {
    setNeedsSetup(false);
    setCurrentUser(user);
    if (context?.approvedSignature !== undefined) {
      setApprovedSignature(context.approvedSignature);
    }
    if (context?.activeStamp !== undefined) {
      setActiveStamp(context.activeStamp);
    }
    setActiveNav('dashboard');
    await refreshQueueSnapshot();
    if (!context?.offlineMode && getAuthToken()) {
      void runSyncCycle();
    }
  };

  const handleLogout = async () => {
    try {
      if (navigator.onLine && getAuthToken()) {
        await apiFetch('/api/auth/logout', { method: 'POST' });
      }
    } catch {
      // Ignore
    }
    setAuthToken(null);
    clearActiveVaultSession();
    await refreshQueueSnapshot();
    setCurrentUser(null);
    setSelectedInspection(null);
    void checkServerAuthStatus();
  };

  const handleCreateInspection = async () => {
    if (!currentUser) return;
    const tpl = templates.find((t) => t.id === selectedTemplateId) ?? templates[0];
    const data = createEmptyInspectionData(
      currentUser.full_name,
      tpl?.condominium ?? 'Condomínio Kizomba'
    );
    const clientId = crypto.randomUUID();

    const createOfflineDraft = async () => {
      const now = new Date().toISOString();
      const offlineInsp: InspectionRecord = {
        id: clientId,
        inspection_number: `OFF-${clientId.slice(0, 6).toUpperCase()}`,
        template_id: tpl?.id ?? 'tpl_kizomba_pintura_01',
        template_title: tpl?.title ?? 'FICHA DE VISTORIA TÉCNICA — TRABALHOS DE PINTURA EXTERIOR',
        condominium: data.sec1.condominium,
        house_number: '',
        street: '',
        inspection_date: data.sec1.inspectionDate,
        technician_id: currentUser.id,
        technician_name: currentUser.full_name,
        status: 'em_preenchimento',
        version: 1,
        parent_inspection_id: null,
        data,
        signature_id: null,
        signature_file_id: null,
        manual_signature_file_id: null,
        signature_applied_at: null,
        stamp_id: null,
        stamp_file_id: null,
        stamp_version: null,
        stamp_entity: null,
        stamp_applied_at: null,
        reviewer_id: null,
        reviewer_name: null,
        review_note: null,
        submitted_at: null,
        approved_at: null,
        approved_by: null,
        approved_by_name: null,
        verification_code: 'PENDENTE-SYNC',
        photos: [],
        versions: [
          {
            id: crypto.randomUUID(),
            inspection_id: clientId,
            version: 1,
            change_reason: 'Criação inicial em modo offline',
            created_by: currentUser.id,
            created_by_name: currentUser.full_name,
            created_at: now,
          },
        ],
        created_at: now,
        updated_at: now,
        _syncState: 'pending',
        _localUpdatedAt: now,
      };
      await enqueueCreateInspection(offlineInsp);
      setNewModalOpen(false);
      setSelectedInspection(offlineInsp);
      setActiveNav('inspections');
      await loadWorkspaceData();
    };

    if (!navigator.onLine || !getAuthToken()) {
      await createOfflineDraft();
      return;
    }

    try {
      const res = await apiFetch<{ inspection: InspectionRecord }>('/api/inspections', {
        method: 'POST',
        body: JSON.stringify({
          clientId,
          templateId: tpl?.id ?? 'tpl_kizomba_pintura_01',
          data,
          status: 'em_preenchimento',
        }),
      });
      const synced: InspectionRecord = {
        ...res.inspection,
        _syncState: 'synced',
        _serverUpdatedAt: res.inspection.updated_at,
      };
      await saveEncryptedInspection(synced);
      setNewModalOpen(false);
      setSelectedInspection(synced);
      setActiveNav('inspections');
      await loadWorkspaceData();
    } catch (err: any) {
      if (!navigator.onLine || err?.name === 'TypeError' || err?.status === undefined || err?.status >= 502) {
        await createOfflineDraft();
      } else {
        throw err;
      }
    }
  };

  const handleConfirmDeleteDraft = async () => {
    if (!deleteTarget) return;
    try {
      if (deleteTarget.inspection_number.startsWith('OFF-')) {
        const q = await getSyncQueueItems();
        for (const item of q) {
          if (item.inspectionId === deleteTarget.id) {
            await deleteSyncQueueItem(item.id);
          }
        }
        await deleteEncryptedInspection(deleteTarget.id);
        await refreshQueueSnapshot();
      } else {
        await apiFetch(`/api/inspections/${deleteTarget.id}`, { method: 'DELETE' });
        await deleteEncryptedInspection(deleteTarget.id);
      }
      setDeleteTarget(null);
      await loadWorkspaceData();
    } catch {
      setDeleteTarget(null);
    }
  };

  const handleMarkAllRead = async () => {
    await apiFetch('/api/notifications/read-all', { method: 'POST' });
    setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
  };

  const handleOpenNotification = async (n: NotificationRecord) => {
    if (!n.is_read) {
      await apiFetch(`/api/notifications/${n.id}/read`, { method: 'PATCH' });
      setNotifications((prev) => prev.map((x) => (x.id === n.id ? { ...x, is_read: true } : x)));
    }
    setNotifOpen(false);
    if (n.entity_type === 'inspection') {
      try {
        const res = await apiFetch<{ inspection: InspectionRecord }>(`/api/inspections/${n.entity_id}`);
        setSelectedInspection(res.inspection);
        setActiveNav('inspections');
      } catch {
        // Ignore
      }
    } else if (n.entity_type === 'signature') {
      setSelectedInspection(null);
      setActiveNav('signatures');
    } else if (n.entity_type === 'user') {
      setSelectedInspection(null);
      setActiveNav('users');
    }
  };

  const handleChangeOwnPassword = async (e: FormEvent) => {
    e.preventDefault();
    setPwdFeedback(null);
    try {
      await apiFetch('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword: currPwd, newPassword: newPwd }),
      });
      setCurrPwd('');
      setNewPwd('');
      setPwdFeedback({ type: 'ok', text: 'Palavra-passe actualizada com sucesso.' });
    } catch (err: any) {
      setPwdFeedback({ type: 'err', text: err.message });
    }
  };

  if (bootLoading) {
    return (
      <div className="min-h-screen bg-neutral-50 flex items-center justify-center text-sm text-neutral-600">
        A inicializar Sistema de Vistorias Técnicas...
      </div>
    );
  }

  if (!currentUser) {
    return (
      <LoginView
        needsSetup={needsSetup}
        authStatusError={authStatusError}
        checkingStatus={checkingAuthStatus}
        onRetryStatus={checkServerAuthStatus}
        initialVerifyCode={initialVerifyCode}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  const unreadCount = notifications.filter((n) => !n.is_read).length;
  const canCreateInspection = currentUser.role === 'admin' || currentUser.permissions.can_create_inspection;

  const navItems: { id: NavSection; label: string; icon: any; show: boolean }[] = [
    { id: 'dashboard', label: 'Painel Geral', icon: LayoutDashboard, show: true },
    { id: 'inspections', label: 'Fichas de Vistoria', icon: ClipboardList, show: true },
    { id: 'signatures', label: 'Assinaturas', icon: PenTool, show: true },
    { id: 'stamps', label: 'Carimbo Institucional', icon: Stamp, show: true },
    {
      id: 'users',
      label: 'Utilizadores',
      icon: Users,
      show: currentUser.role === 'admin' || currentUser.permissions.can_manage_users,
    },
    {
      id: 'templates',
      label: 'Modelos de Fichas',
      icon: FileCode2,
      show: currentUser.role === 'admin' || currentUser.permissions.can_manage_templates,
    },
    { id: 'audit', label: 'Auditoria e Segurança', icon: ShieldCheck, show: true },
  ];

  const renderInspectionTable = (rows: InspectionRecord[]) => (
    <div className="bg-white border border-neutral-200 rounded-lg overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-neutral-200 bg-neutral-50 text-xs font-semibold text-neutral-600">
              <th className="py-3 px-4">N.º Ficha</th>
              <th className="py-3 px-4">Imóvel / Condomínio</th>
              <th className="py-3 px-4">Técnico</th>
              <th className="py-3 px-4">Data</th>
              <th className="py-3 px-4">Estado</th>
              <th className="py-3 px-4 text-right">Acções</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-200 text-sm">
            {rows.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-10 text-center text-neutral-500">
                  <p className="text-sm font-medium text-neutral-700">Nenhuma ficha de vistoria encontrada.</p>
                  {canCreateInspection && (
                    <button
                      type="button"
                      onClick={() => setNewModalOpen(true)}
                      className="mt-3 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-orange-600 hover:bg-orange-700 rounded-md"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Criar Primeira Vistoria
                    </button>
                  )}
                </td>
              </tr>
            ) : (
              rows.map((insp) => (
                <tr key={insp.id} className="hover:bg-neutral-50 transition-colors">
                  <td className="py-3 px-4 font-mono text-xs font-semibold text-neutral-950 whitespace-nowrap">
                    {insp.inspection_number}
                    <span className="text-neutral-400 font-normal ml-1.5">v{insp.version}</span>
                  </td>
                  <td className="py-3 px-4">
                    <p className="font-medium text-neutral-950 text-xs sm:text-sm">
                      {insp.house_number ? `Casa ${insp.house_number}` : 'Sem número'} · {insp.street || 'Rua por definir'}
                    </p>
                    <p className="text-xs text-neutral-500">{insp.condominium}</p>
                  </td>
                  <td className="py-3 px-4 text-xs text-neutral-700 whitespace-nowrap">{insp.technician_name}</td>
                  <td className="py-3 px-4 font-mono text-xs text-neutral-600 whitespace-nowrap tabular-nums">
                    {insp.inspection_date}
                  </td>
                  <td className="py-3 px-4 text-xs font-semibold whitespace-nowrap">
                    <div className="flex flex-col gap-0.5">
                      <span className={STATUS_STYLE[insp.status]}>{STATUS_LABELS[insp.status]}</span>
                      {insp._syncState === 'pending' && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-orange-700 font-medium">
                          <Clock className="w-3 h-3" />
                          Pendente sync
                        </span>
                      )}
                      {insp._syncState === 'syncing' && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-blue-700 font-medium">
                          <RefreshCw className="w-3 h-3 animate-spin" />
                          A sincronizar
                        </span>
                      )}
                      {insp._syncState === 'error' && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-red-700 font-medium">
                          <AlertTriangle className="w-3 h-3" />
                          Erro sync
                        </span>
                      )}
                      {insp._syncState === 'conflict' && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-red-800 font-semibold">
                          <GitMerge className="w-3 h-3" />
                          Conflito
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="py-3 px-4 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedInspection(insp);
                          setActiveNav('inspections');
                        }}
                        className="px-3 py-1.5 text-xs font-semibold text-neutral-900 bg-neutral-100 hover:bg-neutral-200 rounded transition-colors"
                      >
                        Abrir
                      </button>
                      <button
                        type="button"
                        onClick={() => setPdfPreviewInspection(insp)}
                        className="p-1.5 text-neutral-700 hover:text-orange-600 bg-neutral-100 hover:bg-neutral-200 rounded transition-colors"
                        title="Pré-visualizar e Exportar PDF"
                      >
                        <FileDown className="w-4 h-4" />
                      </button>
                      {['rascunho', 'em_preenchimento'].includes(insp.status) &&
                        (insp.technician_id === currentUser.id || currentUser.role === 'admin') && (
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(insp)}
                            className="p-1.5 text-red-600 hover:bg-red-50 rounded transition-colors"
                            title="Eliminar rascunho"
                          >
                            <Trash2 className="w-4 h-4" />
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
  );

  return (
    <div className="min-h-screen bg-neutral-50 flex no-print">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col w-64 bg-neutral-950 text-white shrink-0 border-r border-neutral-800">
        <div className="h-16 px-5 flex items-center gap-3 border-b border-neutral-800">
          <BrandMark className="w-8 h-8 shrink-0" />
          <div className="min-w-0">
            <p className="font-display font-bold text-sm text-white truncate">SIVT · Gest</p>
            <p className="text-xs text-neutral-400 truncate">Vistorias Técnicas</p>
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {navItems
            .filter((n) => n.show)
            .map((item) => {
              const Icon = item.icon;
              const active = activeNav === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveNav(item.id);
                    setSelectedInspection(null);
                  }}
                  className={`w-full flex items-center gap-3 px-3 py-2.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-orange-600 text-white font-semibold'
                      : 'text-neutral-300 hover:bg-neutral-900 hover:text-white'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
        </nav>

        <div className="p-4 border-t border-neutral-800 space-y-3">
          <button
            type="button"
            onClick={() => setProfileModalOpen(true)}
            className="w-full flex items-center gap-3 text-left hover:bg-neutral-900 p-2 rounded-md transition-colors"
          >
            {currentUser.photo_file_id ? (
              <AuthImage
                fileId={currentUser.photo_file_id}
                alt={currentUser.full_name}
                className="w-8 h-8 rounded-full object-cover shrink-0"
              />
            ) : (
              <div className="w-8 h-8 rounded-full bg-orange-600 text-white text-xs font-bold flex items-center justify-center shrink-0">
                {currentUser.full_name
                  .split(' ')
                  .slice(0, 2)
                  .map((p) => p[0])
                  .join('')
                  .toUpperCase()}
              </div>
            )}
            <div className="min-w-0">
              <p className="text-xs font-semibold text-white truncate">{currentUser.full_name}</p>
              <p className="text-xs text-neutral-400 truncate">{ROLE_LABELS[currentUser.role]}</p>
            </div>
          </button>

          <PWAInstallButton />

          <button
            type="button"
            onClick={handleLogout}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-neutral-300 hover:text-white bg-neutral-900 hover:bg-neutral-800 rounded-md transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            Terminar Sessão
          </button>
        </div>
      </aside>

      {/* Mobile Sidebar Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-black/50" onClick={() => setMobileMenuOpen(false)} />
          <div className="relative w-64 bg-neutral-950 text-white flex flex-col h-full z-10">
            <div className="h-14 px-4 flex items-center justify-between border-b border-neutral-800">
              <div className="flex items-center gap-2.5">
                <BrandMark className="w-7 h-7" />
                <span className="font-display font-bold text-sm">SIVT · Gest</span>
              </div>
              <button type="button" onClick={() => setMobileMenuOpen(false)} className="p-1 text-neutral-400">
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
              {navItems
                .filter((n) => n.show)
                .map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setActiveNav(item.id);
                        setSelectedInspection(null);
                        setMobileMenuOpen(false);
                      }}
                      className={`w-full flex items-center gap-3 px-3 py-2.5 text-xs font-medium rounded-md ${
                        activeNav === item.id ? 'bg-orange-600 text-white font-semibold' : 'text-neutral-300'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
            </nav>
            <div className="p-4 border-t border-neutral-800 space-y-2">
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setProfileModalOpen(true);
                }}
                className="w-full text-left text-xs text-neutral-300 py-1.5"
              >
                Meu Perfil e Permissões
              </button>
              <button
                type="button"
                onClick={handleLogout}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-white bg-neutral-900 rounded-md"
              >
                <LogOut className="w-3.5 h-3.5" />
                Terminar Sessão
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar (3-zone contract) */}
        <header className="h-16 bg-white border-b border-neutral-200 px-4 sm:px-8 flex items-center justify-between gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 text-neutral-700 hover:bg-neutral-100 rounded-md"
              aria-label="Abrir menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <span className="font-display font-bold text-sm sm:text-base text-neutral-950 truncate">
              {selectedInspection
                ? `${selectedInspection.inspection_number} · Casa ${selectedInspection.house_number || '—'}`
                : navItems.find((n) => n.id === activeNav)?.label}
            </span>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <SyncStatusIndicator snapshot={syncSnap} onClick={() => setSyncModalOpen(true)} />

            {/* Notifications */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setNotifOpen((v) => !v)}
                className="relative p-2 text-neutral-700 hover:bg-neutral-100 rounded-md transition-colors"
                aria-label="Notificações"
              >
                <Bell className="w-4 h-4" />
                {unreadCount > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 min-w-4 h-4 px-1 bg-orange-600 text-white text-[10px] font-bold rounded-full flex items-center justify-center tabular-nums">
                    {unreadCount}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div className="absolute right-0 mt-2 w-80 sm:w-96 bg-white border border-neutral-200 rounded-lg shadow-lg z-40 overflow-hidden">
                  <div className="px-4 py-3 border-b border-neutral-200 flex items-center justify-between">
                    <span className="text-xs font-bold text-neutral-950">Notificações</span>
                    {unreadCount > 0 && (
                      <button
                        type="button"
                        onClick={handleMarkAllRead}
                        className="text-xs font-medium text-orange-600 hover:text-orange-700"
                      >
                        Marcar todas como lidas
                      </button>
                    )}
                  </div>
                  <div className="max-h-80 overflow-y-auto divide-y divide-neutral-100">
                    {notifications.length === 0 ? (
                      <p className="p-4 text-xs text-neutral-500 text-center">Sem notificações.</p>
                    ) : (
                      notifications.map((n) => (
                        <button
                          key={n.id}
                          type="button"
                          onClick={() => handleOpenNotification(n)}
                          className={`w-full text-left p-3.5 hover:bg-neutral-50 transition-colors ${
                            n.is_read ? 'opacity-70' : 'bg-orange-50/40'
                          }`}
                        >
                          <p className="text-xs font-semibold text-neutral-950">{n.title}</p>
                          <p className="text-xs text-neutral-600 mt-0.5">{n.message}</p>
                          <p className="text-[11px] font-mono text-neutral-400 mt-1">
                            {new Date(n.created_at).toLocaleString('pt-PT')}
                          </p>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            {canCreateInspection && !selectedInspection && (
              <button
                type="button"
                onClick={() => setNewModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-orange-600 hover:bg-orange-700 rounded-md transition-colors whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                Nova Vistoria
              </button>
            )}
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 p-4 sm:p-8 max-w-7xl w-full mx-auto">
          {selectedInspection ? (
            <InspectionForm
              inspection={selectedInspection}
              currentUser={currentUser}
              approvedSignature={approvedSignature}
              activeStamp={activeStamp}
              onBack={() => {
                setSelectedInspection(null);
                loadWorkspaceData();
              }}
              onUpdated={(updated) => {
                setSelectedInspection(updated);
                loadWorkspaceData();
              }}
            />
          ) : (
            <>
              {/* DASHBOARD VIEW */}
              {activeNav === 'dashboard' && (
                <div className="space-y-8">
                  <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-4 border-b border-neutral-200">
                    <div>
                      <p className="text-xs font-semibold text-orange-600">
                        N.WAYAMI · {ROLE_LABELS[currentUser.role]}
                      </p>
                      <h1 className="font-display text-2xl font-bold text-neutral-950 mt-0.5">
                        Painel de Controlo de Vistorias
                      </h1>
                    </div>
                    {!approvedSignature && currentUser.role === 'tecnico' && (
                      <button
                        type="button"
                        onClick={() => setActiveNav('signatures')}
                        className="text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 px-3.5 py-2 rounded-md hover:bg-amber-100 self-start"
                      >
                        Registe a sua assinatura para validação administrativa →
                      </button>
                    )}
                  </div>

                  {/* Role-specific KPI Strip */}
                  {currentUser.role === 'tecnico' ? (
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-4">
                      {[
                        { label: 'Minhas Fichas', val: stats?.totalMine ?? 0, filter: 'all' },
                        { label: 'Rascunhos', val: stats?.drafts ?? 0, filter: 'em_preenchimento' },
                        { label: 'Submetidas / Análise', val: stats?.submitted ?? 0, filter: 'submetida' },
                        { label: 'Devolvidas', val: stats?.returned ?? 0, filter: 'devolvida' },
                        { label: 'Aprovadas', val: stats?.approved ?? 0, filter: 'aprovada' },
                      ].map((kpi) => (
                        <button
                          key={kpi.label}
                          type="button"
                          onClick={() => {
                            setFilterStatus(kpi.filter);
                            setActiveNav('inspections');
                          }}
                          className="text-left bg-white border border-neutral-200 hover:border-orange-500 rounded-lg p-5 transition-colors"
                        >
                          <span className="text-xs font-medium text-neutral-500 block">{kpi.label}</span>
                          <span className="font-display text-3xl font-bold text-neutral-950 mt-2 block tabular-nums">
                            {kpi.val}
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                      {[
                        { label: 'Total de Vistorias', val: stats?.totalInspections ?? 0, filter: 'all' },
                        { label: 'Em Preenchimento', val: stats?.inProgress ?? 0, filter: 'em_preenchimento' },
                        { label: 'Submetidas', val: stats?.submitted ?? 0, filter: 'submetida' },
                        { label: 'Pendentes de Aprovação', val: stats?.pendingApproval ?? 0, filter: 'em_analise' },
                        { label: 'Fichas Aprovadas', val: stats?.approved ?? 0, filter: 'aprovada' },
                        { label: 'Fichas Devolvidas', val: stats?.returned ?? 0, filter: 'devolvida' },
                        { label: 'Funcionários Activos', val: stats?.activeEmployees ?? 0, nav: 'users' as NavSection },
                        { label: 'Assinaturas Pendentes', val: stats?.pendingSignatures ?? 0, nav: 'signatures' as NavSection },
                      ].map((kpi) => (
                        <button
                          key={kpi.label}
                          type="button"
                          onClick={() => {
                            if (kpi.nav) {
                              setActiveNav(kpi.nav);
                            } else if (kpi.filter) {
                              setFilterStatus(kpi.filter);
                              setActiveNav('inspections');
                            }
                          }}
                          className="text-left bg-white border border-neutral-200 hover:border-orange-500 rounded-lg p-5 transition-colors"
                        >
                          <span className="text-xs font-medium text-neutral-500 block">{kpi.label}</span>
                          <span className="font-display text-3xl font-bold text-neutral-950 mt-2 block tabular-nums">
                            {kpi.val}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Recent Inspections */}
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h2 className="font-display text-base font-bold text-neutral-950">Vistorias Recentes</h2>
                      <button
                        type="button"
                        onClick={() => setActiveNav('inspections')}
                        className="text-xs font-semibold text-orange-600 hover:text-orange-700"
                      >
                        Ver todas e filtrar →
                      </button>
                    </div>
                    {renderInspectionTable(inspections.slice(0, 8))}
                  </div>
                </div>
              )}

              {/* INSPECTIONS LIST & FILTERS */}
              {activeNav === 'inspections' && (
                <div className="space-y-6">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-4 border-b border-neutral-200">
                    <div>
                      <h1 className="font-display text-2xl font-bold text-neutral-950">Fichas de Vistoria Técnica</h1>
                      <p className="text-sm text-neutral-600 mt-0.5">
                        Pesquisa, filtragem avançada, validação, histórico e emissão de PDFs.
                      </p>
                    </div>
                  </div>

                  {/* Filters Bar */}
                  <div className="bg-white border border-neutral-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 text-xs">
                    <div className="relative">
                      <Search className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={filterSearch}
                        onChange={(e) => setFilterSearch(e.target.value)}
                        placeholder="N.º, casa, rua ou técnico..."
                        className="w-full pl-9 pr-3 py-2 border border-neutral-300 rounded-md"
                      />
                    </div>
                    <div>
                      <input
                        type="text"
                        value={filterCondo}
                        onChange={(e) => setFilterCondo(e.target.value)}
                        placeholder="Condomínio..."
                        className="w-full px-3 py-2 border border-neutral-300 rounded-md"
                      />
                    </div>
                    <div>
                      <select
                        value={filterStatus}
                        onChange={(e) => setFilterStatus(e.target.value)}
                        className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white"
                      >
                        <option value="all">Todos os estados</option>
                        {(Object.keys(STATUS_LABELS) as InspectionStatus[]).map((st) => (
                          <option key={st} value={st}>
                            {STATUS_LABELS[st]}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <select
                        value={filterTech}
                        onChange={(e) => setFilterTech(e.target.value)}
                        className="w-full px-3 py-2 border border-neutral-300 rounded-md bg-white"
                      >
                        <option value="all">Todos os técnicos</option>
                        {usersDir.map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.full_name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <input
                        type="date"
                        value={filterDateFrom}
                        onChange={(e) => setFilterDateFrom(e.target.value)}
                        title="Data inicial"
                        className="w-full px-3 py-2 border border-neutral-300 rounded-md"
                      />
                    </div>
                    <div>
                      <input
                        type="date"
                        value={filterDateTo}
                        onChange={(e) => setFilterDateTo(e.target.value)}
                        title="Data final"
                        className="w-full px-3 py-2 border border-neutral-300 rounded-md"
                      />
                    </div>
                  </div>

                  {renderInspectionTable(inspections)}
                </div>
              )}

              {activeNav === 'signatures' && (
                <SignatureModule
                  currentUser={currentUser}
                  onSignatureUpdated={() => {
                    refreshProfileAndContext();
                    loadWorkspaceData();
                  }}
                />
              )}

              {activeNav === 'stamps' && <StampModule currentUser={currentUser} />}

              {activeNav === 'users' && <UserManagementModule currentUser={currentUser} />}

              {activeNav === 'templates' && <TemplatesModule currentUser={currentUser} />}

              {activeNav === 'audit' && <AuditAndBackupModule currentUser={currentUser} />}
            </>
          )}
        </main>
      </div>

      {/* New Inspection Modal */}
      {newModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white border border-neutral-200 rounded-xl max-w-md w-full p-6 space-y-4">
            <h3 className="font-display text-lg font-bold text-neutral-950">Nova Ficha de Vistoria Técnica</h3>
            <div className="space-y-2">
              <label className="block text-xs font-semibold text-neutral-700">Modelo de Ficha</label>
              <select
                value={selectedTemplateId}
                onChange={(e) => setSelectedTemplateId(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-md bg-white"
              >
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.code} — {t.condominium}
                  </option>
                ))}
              </select>
              <p className="text-xs text-neutral-500">
                O nome do técnico ({currentUser.full_name}) e a data actual serão preenchidos automaticamente.
              </p>
            </div>
            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setNewModalOpen(false)}
                className="px-4 py-2 text-xs font-medium text-neutral-700 bg-neutral-100 hover:bg-neutral-200 rounded-md"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleCreateInspection}
                className="px-4 py-2 text-xs font-semibold text-white bg-orange-600 hover:bg-orange-700 rounded-md"
              >
                Iniciar Preenchimento
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Draft Confirmation */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white border border-neutral-200 rounded-xl max-w-md w-full p-6 space-y-4">
            <h3 className="font-display text-lg font-bold text-neutral-950">Eliminar Rascunho</h3>
            <p className="text-sm text-neutral-600">
              Tem a certeza de que pretende eliminar o rascunho{' '}
              <span className="font-mono font-semibold">{deleteTarget.inspection_number}</span>? Esta operação não pode ser
              anulada.
            </p>
            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 text-xs font-medium text-neutral-700 bg-neutral-100 hover:bg-neutral-200 rounded-md"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleConfirmDeleteDraft}
                className="px-4 py-2 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 rounded-md"
              >
                Eliminar Definitivamente
              </button>
            </div>
          </div>
        </div>
      )}

      {/* User Profile & Password Change Modal */}
      {profileModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white border border-neutral-200 rounded-xl max-w-lg w-full p-6 space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-neutral-200">
              <h3 className="font-display text-lg font-bold text-neutral-950">Meu Perfil e Permissões</h3>
              <button type="button" onClick={() => setProfileModalOpen(false)} className="p-1 text-neutral-500">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <span className="text-neutral-500 block">Nome completo</span>
                <span className="font-semibold text-neutral-950">{currentUser.full_name}</span>
              </div>
              <div>
                <span className="text-neutral-500 block">Perfil</span>
                <span className="font-semibold text-neutral-950">{ROLE_LABELS[currentUser.role]}</span>
              </div>
              <div>
                <span className="text-neutral-500 block">E-mail</span>
                <span className="font-medium text-neutral-800">{currentUser.email}</span>
              </div>
              <div>
                <span className="text-neutral-500 block">Departamento / Função</span>
                <span className="font-medium text-neutral-800">
                  {currentUser.department || '—'} · {currentUser.job_title || '—'}
                </span>
              </div>
            </div>

            <form onSubmit={handleChangeOwnPassword} className="pt-4 border-t border-neutral-200 space-y-3">
              <p className="text-xs font-bold text-neutral-900 flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-orange-600" />
                Alterar Palavra-passe
              </p>
              {pwdFeedback && (
                <div
                  className={`p-2.5 rounded text-xs flex items-center gap-2 ${
                    pwdFeedback.type === 'ok' ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-800'
                  }`}
                >
                  {pwdFeedback.type === 'ok' ? <CheckCircle2 className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
                  <span>{pwdFeedback.text}</span>
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="password"
                  required
                  value={currPwd}
                  onChange={(e) => setCurrPwd(e.target.value)}
                  placeholder="Palavra-passe actual"
                  className="px-3 py-2 text-xs border border-neutral-300 rounded-md"
                />
                <input
                  type="password"
                  required
                  minLength={6}
                  value={newPwd}
                  onChange={(e) => setNewPwd(e.target.value)}
                  placeholder="Nova palavra-passe (mín. 6)"
                  className="px-3 py-2 text-xs border border-neutral-300 rounded-md"
                />
              </div>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-semibold text-white bg-neutral-950 hover:bg-neutral-800 rounded-md"
              >
                Actualizar Palavra-passe
              </button>
            </form>
          </div>
        </div>
      )}

      {pdfPreviewInspection && (
        <InspectionDocumentModal
          inspection={pdfPreviewInspection}
          onClose={() => setPdfPreviewInspection(null)}
        />
      )}

      {syncModalOpen && currentUser && (
        <SyncStatusModal
          snapshot={syncSnap}
          currentUser={currentUser}
          onClose={() => setSyncModalOpen(false)}
          onWorkspaceSynced={() => {
            void loadWorkspaceData();
            void refreshProfileAndContext();
          }}
        />
      )}
    </div>
  );
}
