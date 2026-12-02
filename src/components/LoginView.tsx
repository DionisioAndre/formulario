import { useEffect, useState, type FormEvent } from 'react';
import { ShieldCheck, KeyRound, QrCode, ArrowLeft, CheckCircle2, AlertCircle, WifiOff, RefreshCw } from 'lucide-react';
import { BrandMark } from './BrandMark.tsx';
import { apiFetch, setAuthToken } from '../lib/api.ts';
import {
  registerOnlineSessionVault,
  unlockOfflineVault,
  type CachedUserContext,
} from '../lib/offlineVault.ts';
import { STATUS_LABELS, type UserRecord } from '../types/vistoria.ts';

interface LoginViewProps {
  needsSetup: boolean | null;
  authStatusError?: string | null;
  checkingStatus?: boolean;
  onRetryStatus?: () => void;
  initialVerifyCode?: string | null;
  onAuthenticated: (
    user: UserRecord,
    context?: {
      offlineMode?: boolean;
      approvedSignature?: CachedUserContext['approvedSignature'];
      activeStamp?: CachedUserContext['activeStamp'];
    }
  ) => void;
}

export function LoginView({
  needsSetup,
  authStatusError,
  checkingStatus,
  onRetryStatus,
  initialVerifyCode,
  onAuthenticated,
}: LoginViewProps) {
  const [mode, setMode] = useState<'login' | 'setup' | 'forgot' | 'verify'>(
    initialVerifyCode ? 'verify' : needsSetup === true ? 'setup' : 'login'
  );

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [department, setDepartment] = useState('Direcção Técnica');
  const [phone, setPhone] = useState('');

  const [verifyCode, setVerifyCode] = useState(initialVerifyCode ?? '');
  const [verifyResult, setVerifyResult] = useState<any>(null);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);

  useEffect(() => {
    const onOn = () => setIsOnline(true);
    const onOff = () => setIsOnline(false);
    window.addEventListener('online', onOn);
    window.addEventListener('offline', onOff);
    return () => {
      window.removeEventListener('online', onOn);
      window.removeEventListener('offline', onOff);
    };
  }, []);

  useEffect(() => {
    if (mode === 'verify') return;
    if (needsSetup === true) {
      setMode('setup');
    } else if (needsSetup === false && mode === 'setup') {
      setMode('login');
    }
  }, [needsSetup, mode]);

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (!navigator.onLine) {
        const ctx = await unlockOfflineVault(email, password);
        setAuthToken(null);
        onAuthenticated(ctx.user, {
          offlineMode: true,
          approvedSignature: ctx.approvedSignature,
          activeStamp: ctx.activeStamp,
        });
        return;
      }

      try {
        const data = await apiFetch('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email, password }),
        });
        setAuthToken(data.token);
        await registerOnlineSessionVault(email, password, {
          user: data.user,
          approvedSignature: null,
          activeStamp: null,
        });
        onAuthenticated(data.user, { offlineMode: false });
      } catch (err: any) {
        // Fallback to offline vault only on network/server-unreachable errors (not 401/403)
        const isNetworkErr =
          !navigator.onLine || err?.name === 'TypeError' || err?.status === undefined || err?.status >= 502;
        if (isNetworkErr) {
          const ctx = await unlockOfflineVault(email, password);
          setAuthToken(null);
          onAuthenticated(ctx.user, {
            offlineMode: true,
            approvedSignature: ctx.approvedSignature,
            activeStamp: ctx.activeStamp,
          });
          return;
        }
        if (err?.data?.code === 'SETUP_REQUIRED') {
          onRetryStatus?.();
        }
        throw err;
      }
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleBootstrapAdmin = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const data = await apiFetch('/api/auth/bootstrap-admin', {
        method: 'POST',
        body: JSON.stringify({ fullName, email, password, department, phone }),
      });
      setAuthToken(data.token);
      await registerOnlineSessionVault(email, password, {
        user: data.user,
        approvedSignature: null,
        activeStamp: null,
      });
      onAuthenticated(data.user, { offlineMode: false });
    } catch (err: any) {
      if (err?.data?.code === 'ALREADY_CONFIGURED' || err?.status === 409) {
        onRetryStatus?.();
      }
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleForgot = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMessage(null);
    setLoading(true);
    try {
      const res = await apiFetch('/api/auth/request-reset', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
      setInfoMessage(res.message);
    } catch (err: any) {
      if (err?.data?.code === 'SETUP_REQUIRED') {
        onRetryStatus?.();
      }
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleVerify = async (e: FormEvent) => {
    e.preventDefault();
    if (!verifyCode.trim()) return;
    setError(null);
    setVerifyResult(null);
    setLoading(true);
    try {
      const res = await apiFetch(`/api/verify/${encodeURIComponent(verifyCode.trim())}`);
      setVerifyResult(res);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-neutral-50 flex flex-col justify-between">
      <div className="h-1.5 w-full bg-orange-600" />

      <main className="flex-1 flex items-center justify-center px-4 py-10">
        <div className="w-full max-w-4xl grid grid-cols-1 lg:grid-cols-12 bg-white border border-neutral-200 rounded-xl overflow-hidden">
          {/* Institutional Panel */}
          <div className="lg:col-span-5 bg-neutral-950 text-white p-8 flex flex-col justify-between">
            <div className="space-y-6">
              <div className="flex items-center gap-3">
                <BrandMark className="w-10 h-10 shrink-0" />
                <div>
                  <p className="font-display font-bold text-base tracking-tight text-white">SIVT · Gest</p>
                  <p className="text-xs text-neutral-400">Gestão de Vistorias Técnicas</p>
                </div>
              </div>

              <div className="space-y-3 pt-4 border-t border-neutral-800">
                <p className="text-xs font-medium text-orange-500">Documento de Referência</p>
                <h1 className="font-display text-2xl font-bold leading-snug text-white text-balance">
                  Ficha de Vistoria Técnica — Trabalhos de Pintura Exterior
                </h1>
                <p className="text-sm text-neutral-300 leading-relaxed">
                  Plataforma digital institucional para levantamento em campo, registo fotográfico, validação técnica,
                  assinatura verificada, carimbo oficial e emissão documental.
                </p>
              </div>
            </div>

            <div className="pt-8 space-y-3 border-t border-neutral-800 mt-8">
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setInfoMessage(null);
                  setMode(mode === 'verify' ? (needsSetup === true ? 'setup' : 'login') : 'verify');
                }}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 rounded-md transition-colors"
              >
                {mode === 'verify' ? (
                  <>
                    <ArrowLeft className="w-4 h-4" />
                    Voltar ao acesso
                  </>
                ) : (
                  <>
                    <QrCode className="w-4 h-4 text-orange-500" />
                    Verificar Autenticidade de Ficha
                  </>
                )}
              </button>
              <p className="text-xs text-neutral-400">N.WAYAMI · Controlo e Rastreabilidade Documental</p>
            </div>
          </div>

          {/* Interactive Auth / Setup / Verify Form */}
          <div className="lg:col-span-7 p-8 sm:p-10 flex flex-col justify-center">
            {!isOnline && (
              <div className="mb-5 p-3.5 bg-amber-50 border border-amber-200 rounded-md flex items-start gap-2.5 text-xs text-amber-900">
                <WifiOff className="w-4 h-4 mt-0.5 shrink-0 text-amber-700" />
                <span>
                  <strong>Offline — sem ligação à Internet.</strong> Pode iniciar sessão com as credenciais já
                  validadas neste dispositivo para criar, editar e consultar vistorias encriptadas localmente.
                </span>
              </div>
            )}
            {error && (
              <div className="mb-5 p-3.5 bg-red-50 border border-red-200 rounded-md flex items-start gap-2.5 text-sm text-red-800">
                <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-red-600" />
                <span>{error}</span>
              </div>
            )}
            {infoMessage && (
              <div className="mb-5 p-3.5 bg-emerald-50 border border-emerald-200 rounded-md flex items-start gap-2.5 text-sm text-emerald-800">
                <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0 text-emerald-600" />
                <span>{infoMessage}</span>
              </div>
            )}

            {mode !== 'verify' && isOnline && needsSetup === null && authStatusError ? (
              <div className="space-y-4">
                <div className="inline-flex items-center gap-2 text-xs font-semibold text-red-700">
                  <AlertCircle className="w-4 h-4" />
                  Falha na Verificação do Servidor
                </div>
                <h2 className="font-display text-xl font-bold text-neutral-950">
                  Não foi possível confirmar a configuração inicial
                </h2>
                <div className="p-4 bg-red-50 border border-red-200 rounded-md text-sm text-red-900 space-y-1.5">
                  <p className="font-medium">{authStatusError}</p>
                  <p className="text-xs text-red-700">
                    Por segurança, o acesso ao sistema permanece bloqueado até o servidor confirmar se já existe um
                    administrador configurado.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={checkingStatus}
                  onClick={() => onRetryStatus?.()}
                  className="inline-flex items-center justify-center gap-2 py-2.5 px-4 text-sm font-semibold text-white bg-neutral-950 hover:bg-neutral-800 rounded-md transition-colors disabled:opacity-50"
                >
                  <RefreshCw className={`w-4 h-4 ${checkingStatus ? 'animate-spin' : ''}`} />
                  {checkingStatus ? 'A verificar servidor...' : 'Verificar ligação novamente'}
                </button>
              </div>
            ) : (
              <>
            {mode === 'setup' && (
              <form onSubmit={handleBootstrapAdmin} className="space-y-4">
                <div>
                  <div className="inline-flex items-center gap-2 text-xs font-semibold text-orange-600 mb-1">
                    <ShieldCheck className="w-4 h-4" />
                    Configuração Inicial do Sistema
                  </div>
                  <h2 className="font-display text-xl font-bold text-neutral-950">Criar Conta de Administrador Geral</h2>
                  <p className="text-sm text-neutral-600 mt-1">
                    Defina as credenciais do primeiro administrador para gerir utilizadores, assinaturas, carimbo oficial e
                    vistorias.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-neutral-700 mb-1">Nome completo</label>
                    <input
                      type="text"
                      required
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="Ex.: Carlos Manuel Mendes"
                      className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-md focus:outline-none focus:ring-2 focus:ring-orange-600"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-neutral-700 mb-1">Endereço de e-mail</label>
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="admin@nwayami.com"
                      className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-md focus:outline-none focus:ring-2 focus:ring-orange-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-neutral-700 mb-1">Departamento</label>
                    <input
                      type="text"
                      value={department}
                      onChange={(e) => setDepartment(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-md focus:outline-none focus:ring-2 focus:ring-orange-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-neutral-700 mb-1">Contacto telefónico</label>
                    <input
                      type="text"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="+244 923 000 000"
                      className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-md focus:outline-none focus:ring-2 focus:ring-orange-600"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-neutral-700 mb-1">Palavra-passe (mín. 6 caracteres)</label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-md focus:outline-none focus:ring-2 focus:ring-orange-600"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-orange-600 hover:bg-orange-700 rounded-md transition-colors disabled:opacity-50"
                >
                  {loading ? 'A configurar...' : 'Criar Administrador e Entrar'}
                </button>
              </form>
            )}

            {mode === 'login' && (
              <form onSubmit={handleLogin} className="space-y-5">
                <div>
                  <h2 className="font-display text-xl font-bold text-neutral-950">Iniciar Sessão</h2>
                  <p className="text-sm text-neutral-600 mt-1">
                    Aceda com as credenciais atribuídas pelo administrador da organização.
                  </p>
                </div>

                <div className="space-y-4">
                  <div>
                    <label className="block text-xs font-medium text-neutral-700 mb-1">E-mail institucional</label>
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="utilizador@nwayami.com"
                      className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-md focus:outline-none focus:ring-2 focus:ring-orange-600"
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="block text-xs font-medium text-neutral-700">Palavra-passe</label>
                      <button
                        type="button"
                        onClick={() => {
                          setError(null);
                          setInfoMessage(null);
                          setMode('forgot');
                        }}
                        className="text-xs font-medium text-orange-600 hover:text-orange-700"
                      >
                        Recuperar palavra-passe
                      </button>
                    </div>
                    <input
                      type="password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-md focus:outline-none focus:ring-2 focus:ring-orange-600"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-neutral-950 hover:bg-neutral-800 rounded-md transition-colors disabled:opacity-50"
                >
                  {loading ? 'A autenticar...' : 'Entrar no Sistema'}
                </button>
              </form>
            )}

            {mode === 'forgot' && (
              <form onSubmit={handleForgot} className="space-y-5">
                <div>
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setInfoMessage(null);
                      setMode('login');
                    }}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-600 hover:text-neutral-900 mb-3"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    Voltar
                  </button>
                  <div className="flex items-center gap-2 text-orange-600 mb-1">
                    <KeyRound className="w-4 h-4" />
                    <span className="text-xs font-semibold">Recuperação de Acesso</span>
                  </div>
                  <h2 className="font-display text-xl font-bold text-neutral-950">Solicitar Reposição de Palavra-passe</h2>
                  <p className="text-sm text-neutral-600 mt-1">
                    Indique o seu e-mail para notificar o Administrador e receber novas credenciais.
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-medium text-neutral-700 mb-1">Endereço de e-mail</label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="utilizador@nwayami.com"
                    className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-md focus:outline-none focus:ring-2 focus:ring-orange-600"
                  />
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-orange-600 hover:bg-orange-700 rounded-md transition-colors disabled:opacity-50"
                >
                  {loading ? 'A enviar pedido...' : 'Enviar Pedido ao Administrador'}
                </button>
              </form>
            )}

            {mode === 'verify' && (
              <div className="space-y-5">
                <div>
                  <h2 className="font-display text-xl font-bold text-neutral-950">Consulta Autenticada de Ficha</h2>
                  <p className="text-sm text-neutral-600 mt-1">
                    Introduza o código de verificação impresso no documento ou no código QR para confirmar a sua autenticidade.
                  </p>
                </div>

                <form onSubmit={handleVerify} className="flex gap-2">
                  <input
                    type="text"
                    required
                    value={verifyCode}
                    onChange={(e) => setVerifyCode(e.target.value.toUpperCase())}
                    placeholder="Ex.: A1B2C3D4E5F6"
                    className="flex-1 px-3 py-2 text-sm font-mono uppercase border border-neutral-300 rounded-md focus:outline-none focus:ring-2 focus:ring-orange-600"
                  />
                  <button
                    type="submit"
                    disabled={loading}
                    className="px-4 py-2 text-sm font-semibold text-white bg-neutral-950 hover:bg-neutral-800 rounded-md transition-colors whitespace-nowrap"
                  >
                    {loading ? 'A consultar...' : 'Verificar'}
                  </button>
                </form>

                {verifyResult && (
                  <div className="p-4 border border-neutral-200 bg-neutral-50 rounded-md space-y-2 text-sm">
                    <div className="flex items-center justify-between">
                      <span className="font-mono font-semibold text-neutral-950">{verifyResult.inspection_number}</span>
                      <span
                        className={`text-xs font-semibold ${
                          verifyResult.valid ? 'text-emerald-700' : 'text-amber-700'
                        }`}
                      >
                        {verifyResult.valid ? 'Documento Oficial Aprovado' : STATUS_LABELS[verifyResult.status as keyof typeof STATUS_LABELS]}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 pt-2 border-t border-neutral-200 text-xs text-neutral-700">
                      <div>
                        <span className="text-neutral-500 block">Condomínio</span>
                        <span className="font-medium">{verifyResult.condominium}</span>
                      </div>
                      <div>
                        <span className="text-neutral-500 block">Casa / Rua</span>
                        <span className="font-medium">
                          Casa {verifyResult.house_number || '—'} · {verifyResult.street || '—'}
                        </span>
                      </div>
                      <div>
                        <span className="text-neutral-500 block">Técnico Responsável</span>
                        <span className="font-medium">{verifyResult.technician_name}</span>
                      </div>
                      <div>
                        <span className="text-neutral-500 block">Versão / Data</span>
                        <span className="font-medium tabular-nums">
                          v{verifyResult.version} · {verifyResult.inspection_date}
                        </span>
                      </div>
                      {verifyResult.stamp_entity && (
                        <div className="col-span-2">
                          <span className="text-neutral-500 block">Carimbo Institucional</span>
                          <span className="font-medium">
                            {verifyResult.stamp_entity} (v{verifyResult.stamp_version})
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
              </>
            )}
          </div>
        </div>
      </main>

      <footer className="py-4 text-center text-xs text-neutral-500">
        Sistema Digital de Vistorias Técnicas · N.WAYAMI
      </footer>
    </div>
  );
}
