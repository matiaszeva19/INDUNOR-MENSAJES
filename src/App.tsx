import React, { useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  query,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  Activity,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  History,
  Instagram,
  Link2,
  LogIn,
  LogOut,
  MessageCircle,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  auth,
  db,
  getAuthHeader,
  getStandaloneUrl,
  handleFirestoreError,
  isEmbeddedIframe,
  OperationType,
  signInWithGoogle,
  signOutUser,
} from './firebase';
import type {
  Automation,
  BackfillScanResult,
  BackfillSendResult,
  InstagramConfigView,
  InstagramMedia,
  MatchType,
  SimulationResult,
  WebhookLog,
} from './types';

type Tab = 'automations' | 'backfill' | 'connection' | 'logs';

interface RuleDraft {
  id?: string;
  name: string;
  mediaId: string;
  mediaLabel: string;
  keywordsInput: string;
  matchType: MatchType;
  dmMessage: string;
  linkButtonTitle: string;
  linkButtonUrl: string;
  publicReplyEnabled: boolean;
  publicReplyMessage: string;
  active: boolean;
}

const EMPTY_DRAFT: RuleDraft = {
  name: '',
  mediaId: 'ALL',
  mediaLabel: 'Todas las publicaciones y Reels',
  keywordsInput: 'INFO, PRECIO',
  matchType: 'CONTAINS',
  dmMessage:
    '¡Hola {username}! Gracias por comentar 😊 Acá te paso toda la info que pediste:',
  linkButtonTitle: '',
  linkButtonUrl: '',
  publicReplyEnabled: true,
  publicReplyMessage:
    '¡Te envié toda la info por mensaje privado! 📩 | ¡Listo {username}, revisá tus mensajes privados! ✨',
  active: true,
};

function parseKeywords(input: string): string[] {
  return Array.from(
    new Set(
      input
        .split(/[\n,;]+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => s.slice(0, 60))
    )
  ).slice(0, 20);
}

function previewDm(template: string, username = 'cliente_ig'): string {
  return template.replace(/\{username\}/gi, `@${username}`).trim();
}

function formatDate(iso: string): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('es-AR', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authPopupHint, setAuthPopupHint] = useState(false);

  const [tab, setTab] = useState<Tab>('automations');
  const [automations, setAutomations] = useState<Automation[]>([]);
  const [logs, setLogs] = useState<WebhookLog[]>([]);
  const [config, setConfig] = useState<InstagramConfigView | null>(null);
  const [posts, setPosts] = useState<InstagramMedia[]>([]);
  const [loadingPosts, setLoadingPosts] = useState(false);

  const [banner, setBanner] = useState<{ type: 'error' | 'success' | 'info'; text: string } | null>(
    null
  );
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Rule modal
  const [modalOpen, setModalOpen] = useState(false);
  const [draft, setDraft] = useState<RuleDraft>(EMPTY_DRAFT);
  const [savingRule, setSavingRule] = useState(false);

  // Connection form
  const [apiHost, setApiHost] = useState<'instagram' | 'facebook'>('instagram');
  const [accessTokenInput, setAccessTokenInput] = useState('');
  const [appSecretInput, setAppSecretInput] = useState('');
  const [facebookAppSecretInput, setFacebookAppSecretInput] = useState('');
  const [accountIdInput, setAccountIdInput] = useState('');
  const [savingConfig, setSavingConfig] = useState(false);

  // Simulator
  const [simComment, setSimComment] = useState('Hola! quiero info porfa');
  const [simUser, setSimUser] = useState('maria_ok');
  const [simMediaId, setSimMediaId] = useState('ALL');
  const [simLoading, setSimLoading] = useState(false);
  const [simResult, setSimResult] = useState<SimulationResult | null>(null);

  // Backfill (existing comments)
  const [bfMediaId, setBfMediaId] = useState('');
  const [bfAutomationId, setBfAutomationId] = useState('ALL');
  const [bfSkipDuplicates, setBfSkipDuplicates] = useState(true);
  const [bfScanning, setBfScanning] = useState(false);
  const [bfScanResult, setBfScanResult] = useState<BackfillScanResult | null>(null);
  const [bfSelectedIds, setBfSelectedIds] = useState<string[]>([]);
  const [bfSending, setBfSending] = useState(false);
  const [bfSendResult, setBfSendResult] = useState<BackfillSendResult | null>(null);

  const webhookUrl = useMemo(() => `${window.location.origin}/api/webhook`, []);

  const showBanner = (type: 'error' | 'success' | 'info', text: string) => {
    setBanner({ type, text });
  };

  async function ensureSignedIn(): Promise<User | null> {
    if (auth.currentUser) return auth.currentUser;
    try {
      const signed = await signInWithGoogle();
      setAuthPopupHint(false);
      return signed;
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (
        isEmbeddedIframe() ||
        code === 'auth/popup-blocked' ||
        code === 'auth/popup-closed-by-user' ||
        code === 'auth/cancelled-popup-request' ||
        code === 'auth/unauthorized-domain'
      ) {
        setAuthPopupHint(true);
      }
      showBanner(
        'error',
        'No se pudo completar el inicio de sesión con Google. Si el navegador bloqueó la ventana emergente, abrí la app en una pestaña nueva.'
      );
      return null;
    }
  }

  async function fetchConfig() {
    try {
      const headers = await getAuthHeader();
      const res = await fetch('/api/config', { headers });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo cargar la configuración.');
      setConfig(data);
      setApiHost(data.apiHost || 'instagram');
      setAccountIdInput(data.instagramAccountId || '');
    } catch (err: unknown) {
      console.error(err);
    }
  }

  useEffect(() => {
    let unsubAuto: Unsubscribe | null = null;
    let unsubLogs: Unsubscribe | null = null;

    const unsubAuth = onAuthStateChanged(auth, (currentUser) => {
      unsubAuto?.();
      unsubLogs?.();
      unsubAuto = null;
      unsubLogs = null;

      setUser(currentUser);
      setAuthReady(true);

      if (!currentUser) {
        setAutomations([]);
        setLogs([]);
        setConfig(null);
        setPosts([]);
        return;
      }

      fetchConfig();

      const autoQuery = query(
        collection(db, 'automations'),
        where('ownerId', '==', currentUser.uid)
      );
      unsubAuto = onSnapshot(
        autoQuery,
        (snap) => {
          const list = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<Automation, 'id'>) }))
            .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
          setAutomations(list);
        },
        (err) => {
          try {
            handleFirestoreError(err, OperationType.LIST, 'automations');
          } catch (wrapped) {
            showBanner('error', 'Error al leer tus automatizaciones.');
          }
        }
      );

      const logsQuery = query(
        collection(db, 'webhookLogs'),
        where('ownerId', '==', currentUser.uid)
      );
      unsubLogs = onSnapshot(
        logsQuery,
        (snap) => {
          const list = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<WebhookLog, 'id'>) }))
            .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
            .slice(0, 100);
          setLogs(list);
        },
        (err) => {
          try {
            handleFirestoreError(err, OperationType.LIST, 'webhookLogs');
          } catch {
            showBanner('error', 'Error al leer el historial de actividad.');
          }
        }
      );
    });

    return () => {
      unsubAuth();
      unsubAuto?.();
      unsubLogs?.();
    };
  }, []);

  async function copyText(key: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      showBanner('info', 'Copiá manualmente el valor seleccionado.');
    }
  }

  function openNewRule() {
    setDraft(EMPTY_DRAFT);
    setModalOpen(true);
  }

  function openEditRule(rule: Automation) {
    setDraft({
      id: rule.id,
      name: rule.name,
      mediaId: rule.mediaId || 'ALL',
      mediaLabel: rule.mediaLabel || (rule.mediaId === 'ALL' ? 'Todas las publicaciones y Reels' : rule.mediaId),
      keywordsInput: (rule.keywords || []).join(', '),
      matchType: rule.matchType || 'CONTAINS',
      dmMessage: rule.dmMessage || '',
      linkButtonTitle: rule.linkButtonTitle || '',
      linkButtonUrl: rule.linkButtonUrl || '',
      publicReplyEnabled: Boolean(rule.publicReplyEnabled),
      publicReplyMessage: rule.publicReplyMessage || '',
      active: rule.active !== false,
    });
    setModalOpen(true);
  }

  async function handleSaveRule(e: React.FormEvent) {
    e.preventDefault();
    const keywords = parseKeywords(draft.keywordsInput);
    if (!draft.name.trim()) {
      showBanner('error', 'Poné un nombre para identificar esta regla.');
      return;
    }
    if (keywords.length === 0) {
      showBanner('error', 'Ingresá al menos una palabra clave (ej. INFO, PRECIO).');
      return;
    }
    if (!draft.dmMessage.trim()) {
      showBanner('error', 'Escribí el mensaje privado (DM) que se va a enviar.');
      return;
    }
    if (
      draft.linkButtonUrl.trim() &&
      !/^https?:\/\//i.test(draft.linkButtonUrl.trim())
    ) {
      showBanner('error', 'El enlace del botón debe empezar con https://');
      return;
    }

    const currentUser = await ensureSignedIn();
    if (!currentUser) return;

    setSavingRule(true);
    const now = new Date().toISOString();
    const payload = {
      ownerId: currentUser.uid,
      name: draft.name.trim().slice(0, 100),
      active: draft.active,
      mediaId: (draft.mediaId || 'ALL').trim().slice(0, 100),
      mediaLabel: (draft.mediaLabel || 'Todas las publicaciones y Reels').trim().slice(0, 200),
      keywords,
      matchType: draft.matchType,
      dmMessage: draft.dmMessage.trim().slice(0, 1000),
      linkButtonTitle: draft.linkButtonTitle.trim().slice(0, 20),
      linkButtonUrl: draft.linkButtonUrl.trim().slice(0, 500),
      publicReplyEnabled: draft.publicReplyEnabled,
      publicReplyMessage: draft.publicReplyMessage.trim().slice(0, 500),
      updatedAt: now,
    };

    try {
      if (draft.id) {
        await updateDoc(doc(db, 'automations', draft.id), payload);
        showBanner('success', `Regla "${payload.name}" actualizada.`);
      } else {
        await addDoc(collection(db, 'automations'), {
          ...payload,
          triggerCount: 0,
          createdAt: now,
        });
        showBanner('success', `Regla "${payload.name}" creada y activa.`);
      }
      setModalOpen(false);
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.WRITE, 'automations');
      } catch {
        showBanner('error', 'No se pudo guardar la regla. Verificá los datos e intentá de nuevo.');
      }
    } finally {
      setSavingRule(false);
    }
  }

  async function toggleRuleActive(rule: Automation) {
    const currentUser = await ensureSignedIn();
    if (!currentUser) return;
    try {
      await updateDoc(doc(db, 'automations', rule.id), {
        active: !rule.active,
        updatedAt: new Date().toISOString(),
      });
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.UPDATE, `automations/${rule.id}`);
      } catch {
        showBanner('error', 'No se pudo cambiar el estado de la regla.');
      }
    }
  }

  async function handleDeleteRule(rule: Automation) {
    if (!window.confirm(`¿Eliminar la regla "${rule.name}"?`)) return;
    const currentUser = await ensureSignedIn();
    if (!currentUser) return;
    try {
      await deleteDoc(doc(db, 'automations', rule.id));
      showBanner('success', `Regla "${rule.name}" eliminada.`);
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.DELETE, `automations/${rule.id}`);
      } catch {
        showBanner('error', 'No se pudo eliminar la regla.');
      }
    }
  }

  async function handleSaveConfig(e: React.FormEvent, testConnection: boolean) {
    e.preventDefault();
    const currentUser = await ensureSignedIn();
    if (!currentUser) return;

    setSavingConfig(true);
    try {
      const headers = await getAuthHeader();
      const res = await fetch('/api/config', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          apiHost,
          instagramAccountId: accountIdInput.trim(),
          accessToken: accessTokenInput.trim(),
          appSecret: appSecretInput.trim(),
          facebookAppSecret: facebookAppSecretInput.trim(),
          testConnection,
        }),
      });
      const data = await res.json();
      if (data.config) {
        setConfig(data.config);
        setApiHost(data.config.apiHost || 'instagram');
        setAccountIdInput(data.config.instagramAccountId || '');
      }
      if (!res.ok) {
        showBanner('error', data.error || 'No se pudo validar la conexión con Instagram.');
      } else {
        setAccessTokenInput('');
        setAppSecretInput('');
        setFacebookAppSecretInput('');
        showBanner(
          'success',
          testConnection && data.config?.instagramUsername
            ? `¡Conectado correctamente a @${data.config.instagramUsername}! Ya está listo para responder comentarios 24/7.`
            : 'Configuración guardada correctamente.'
        );
      }
    } catch {
      showBanner('error', 'Error de red al guardar la configuración.');
    } finally {
      setSavingConfig(false);
    }
  }

  async function handleRotateToken() {
    const currentUser = await ensureSignedIn();
    if (!currentUser) return;
    try {
      const headers = await getAuthHeader();
      const res = await fetch('/api/config/rotate-verify-token', {
        method: 'POST',
        headers,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setConfig(data.config);
      showBanner('success', 'Verify Token regenerado. Actualizalo también en tu Meta App.');
    } catch {
      showBanner('error', 'No se pudo regenerar el Verify Token.');
    }
  }

  async function handleSyncPosts() {
    const currentUser = await ensureSignedIn();
    if (!currentUser) return;
    setLoadingPosts(true);
    try {
      const headers = await getAuthHeader();
      const res = await fetch('/api/instagram/posts', { headers });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Error al sincronizar publicaciones.');
      setPosts(data.posts || []);
      showBanner('success', `Se cargaron ${(data.posts || []).length} publicaciones recientes de Instagram.`);
    } catch (err: unknown) {
      showBanner('error', (err as Error).message || 'No se pudieron traer las publicaciones.');
    } finally {
      setLoadingPosts(false);
    }
  }

  async function handleSimulate(e: React.FormEvent) {
    e.preventDefault();
    const currentUser = await ensureSignedIn();
    if (!currentUser) return;
    setSimLoading(true);
    setSimResult(null);
    try {
      const headers = await getAuthHeader();
      const res = await fetch('/api/simulate', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          commentText: simComment,
          commenterUsername: simUser,
          mediaId: simMediaId,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo simular.');
      setSimResult(data);
    } catch (err: unknown) {
      showBanner('error', (err as Error).message || 'Error en la simulación.');
    } finally {
      setSimLoading(false);
    }
  }

  async function handleScanBackfill(e?: React.FormEvent) {
    if (e) e.preventDefault();
    const currentUser = await ensureSignedIn();
    if (!currentUser) return;
    if (!bfMediaId.trim()) {
      showBanner('error', 'Elegí una publicación de Instagram o pegá el Media ID del post.');
      return;
    }
    setBfScanning(true);
    setBfSendResult(null);
    try {
      const headers = await getAuthHeader();
      const res = await fetch('/api/backfill/scan', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          mediaId: bfMediaId.trim(),
          automationId: bfAutomationId,
          skipDuplicateUsers: bfSkipDuplicates,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudieron escanear los comentarios.');
      setBfScanResult(data);
      setBfSelectedIds((data.readyItems || []).map((i: { commentId: string }) => i.commentId));
      showBanner(
        'info',
        `Escaneo listo: ${data.summary.total} comentarios revisados, ${data.summary.ready} pendientes para enviar y ${data.summary.repliedByOwner} omitidos porque ya los respondiste vos.`
      );
    } catch (err: unknown) {
      showBanner('error', (err as Error).message || 'Error al escanear comentarios.');
    } finally {
      setBfScanning(false);
    }
  }

  function toggleBackfillId(commentId: string) {
    setBfSelectedIds((prev) =>
      prev.includes(commentId) ? prev.filter((id) => id !== commentId) : [...prev, commentId]
    );
  }

  function toggleAllBackfill() {
    if (!bfScanResult) return;
    if (bfSelectedIds.length === bfScanResult.readyItems.length) {
      setBfSelectedIds([]);
    } else {
      setBfSelectedIds(bfScanResult.readyItems.map((i) => i.commentId));
    }
  }

  async function handleSendBackfillBatch() {
    if (!bfScanResult) return;
    const currentUser = await ensureSignedIn();
    if (!currentUser) return;
    const selectedItems = bfScanResult.readyItems.filter((item) =>
      bfSelectedIds.includes(item.commentId)
    );
    if (selectedItems.length === 0) {
      showBanner('error', 'Seleccioná al menos un comentario pendiente para enviar.');
      return;
    }
    const batchToSend = selectedItems.slice(0, 25);
    setBfSending(true);
    setBfSendResult(null);
    try {
      const headers = await getAuthHeader();
      const res = await fetch('/api/backfill/send', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          mediaId: bfScanResult.mediaId,
          items: batchToSend,
        }),
      });
      const data: BackfillSendResult = await res.json();
      if (!res.ok) {
        throw new Error((data as unknown as { error?: string }).error || 'Error al enviar la tanda.');
      }
      setBfSendResult(data);

      const processedIds = new Set(data.results.map((r) => r.commentId));
      setBfScanResult((prev) =>
        prev
          ? {
              ...prev,
              readyItems: prev.readyItems.filter((item) => !processedIds.has(item.commentId)),
              summary: {
                ...prev.summary,
                ready: Math.max(0, prev.summary.ready - processedIds.size),
                alreadySent: prev.summary.alreadySent + data.sent,
              },
            }
          : null
      );
      setBfSelectedIds((prev) => prev.filter((id) => !processedIds.has(id)));

      if (data.rateLimited) {
        showBanner('error', data.rateLimitMessage || 'Instagram pausó temporalmente los envíos.');
      } else {
        showBanner(
          'success',
          `Tanda finalizada: ${data.sent} DMs enviados, ${data.skipped} omitidos, ${data.failed} con error.`
        );
      }
    } catch (err: unknown) {
      showBanner('error', (err as Error).message || 'No se pudo enviar la tanda de DMs.');
    } finally {
      setBfSending(false);
    }
  }

  const stats = useMemo(() => {
    const activeRules = automations.filter((a) => a.active).length;
    const sentDms = logs.filter((l) => l.dmStatus === 'SENT').length;
    const sentReplies = logs.filter((l) => l.publicReplyStatus === 'SENT').length;
    const failed = logs.filter((l) => l.dmStatus === 'FAILED').length;
    const totalAttempts = sentDms + failed;
    const successRate =
      totalAttempts > 0 ? Math.round((sentDms / totalAttempts) * 100) : 100;
    return { activeRules, sentDms, sentReplies, successRate };
  }, [automations, logs]);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <div className="brand-icon">
              <Instagram size={22} />
            </div>
            <div>
              <div className="brand-title">INDUNOR Mensajes</div>
              <div className="brand-sub">Comentarios a DM automático 24/7</div>
            </div>
          </div>

          <div className="topbar-right">
            <div className={`status-pill ${config?.connected ? 'connected' : 'pending'}`}>
              <span className="status-dot" />
              {config?.connected && config.instagramUsername
                ? `Conectado: @${config.instagramUsername}`
                : 'Instagram pendiente'}
            </div>

            {authReady && user ? (
              <>
                <div className="user-chip">
                  {user.photoURL ? <img src={user.photoURL} alt="" /> : null}
                  <span>{user.displayName || user.email}</span>
                </div>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => signOutUser()}
                  title="Cerrar sesión"
                >
                  <LogOut size={15} />
                  Salir
                </button>
              </>
            ) : (
              <button className="btn btn-dark btn-sm" onClick={() => ensureSignedIn()}>
                <LogIn size={15} />
                Iniciar sesión con Google
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="container">
        {authPopupHint && (
          <div className="alert alert-info" role="alert">
            <div>
              <strong>¿No se abrió la ventana de Google?</strong> Abrí la app directamente en una
              pestaña del navegador para iniciar sesión sin bloqueos.
            </div>
            <a
              className="btn btn-dark btn-sm"
              href={getStandaloneUrl()}
              target="_blank"
              rel="noopener noreferrer"
            >
              <ExternalLink size={14} />
              Open in Browser to Sign In
            </a>
          </div>
        )}

        {banner && (
          <div className={`alert alert-${banner.type}`} role="alert">
            <div>{banner.text}</div>
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => setBanner(null)}
              aria-label="Cerrar aviso"
            >
              <X size={15} />
            </button>
          </div>
        )}

        <nav className="tabs" aria-label="Secciones principales">
          <button
            className={`tab-btn ${tab === 'automations' ? 'active' : ''}`}
            onClick={() => setTab('automations')}
          >
            <Sparkles size={16} />
            Automatizaciones
            <span className="tab-badge">{automations.length}</span>
          </button>
          <button
            className={`tab-btn ${tab === 'backfill' ? 'active' : ''}`}
            onClick={() => {
              setTab('backfill');
              if (config?.connected && posts.length === 0 && !loadingPosts) {
                handleSyncPosts();
              }
            }}
          >
            <History size={16} />
            Comentarios anteriores
            {bfScanResult && bfScanResult.readyItems.length > 0 && (
              <span className="tab-badge">{bfScanResult.readyItems.length}</span>
            )}
          </button>
          <button
            className={`tab-btn ${tab === 'connection' ? 'active' : ''}`}
            onClick={() => setTab('connection')}
          >
            <Settings size={16} />
            Conexión Instagram
          </button>
          <button
            className={`tab-btn ${tab === 'logs' ? 'active' : ''}`}
            onClick={() => setTab('logs')}
          >
            <Activity size={16} />
            Actividad
            <span className="tab-badge">{logs.length}</span>
          </button>
        </nav>

        {tab === 'automations' && (
          <>
            <section className="stats-grid">
              <div className="stat-card">
                <div className="stat-label">Reglas activas</div>
                <div className="stat-value">{stats.activeRules}</div>
              </div>
              <div className="stat-card">
                <div className="stat-label">DMs enviados</div>
                <div className="stat-value">{stats.sentDms}</div>
              </div>
              <div className="stat-card">
                <div className="stat-label">Respuestas públicas</div>
                <div className="stat-value">{stats.sentReplies}</div>
              </div>
              <div className="stat-card">
                <div className="stat-label">Tasa de entrega</div>
                <div className="stat-value">{stats.successRate}%</div>
              </div>
            </section>

            <div className="main-grid">
              <section className="card">
                <div className="card-header">
                  <div>
                    <h2 className="card-title">
                      <MessageCircle size={18} />
                      Reglas de palabras clave
                    </h2>
                    <p className="card-subtitle">
                      Cuando alguien comente alguna de tus palabras clave, se enviará el DM al
                      instante.
                    </p>
                  </div>
                  <button className="btn btn-primary" onClick={openNewRule}>
                    <Plus size={16} />
                    Nueva regla
                  </button>
                </div>

                {automations.length === 0 ? (
                  <div className="empty-state">
                    <Sparkles size={34} />
                    <h3>Creá tu primera automatización</h3>
                    <p>
                      Definí palabras clave como <strong>INFO</strong>, <strong>PRECIO</strong> o{' '}
                      <strong>CATÁLOGO</strong> para responder comentarios y enviar un DM privado
                      automáticamente las 24 horas.
                    </p>
                    <button className="btn btn-primary" onClick={openNewRule}>
                      <Plus size={16} />
                      Crear primera regla
                    </button>
                  </div>
                ) : (
                  <div className="rule-list">
                    {automations.map((rule) => (
                      <article
                        key={rule.id}
                        className={`rule-card ${rule.active ? '' : 'paused'}`}
                      >
                        <div className="rule-top">
                          <div>
                            <h3 className="rule-name">{rule.name}</h3>
                            <div className="rule-meta">
                              <span>
                                {rule.mediaId === 'ALL'
                                  ? 'Todas las publicaciones y Reels'
                                  : `Post: ${rule.mediaLabel || rule.mediaId}`}
                              </span>
                              <span>•</span>
                              <span>
                                {rule.matchType === 'EXACT' ? 'Palabra exacta' : 'Contiene palabra'}
                              </span>
                              <span>•</span>
                              <span>{rule.triggerCount || 0} disparos</span>
                            </div>
                          </div>

                          <div className="rule-actions">
                            <label className="switch" title={rule.active ? 'Activa' : 'Pausada'}>
                              <input
                                type="checkbox"
                                checked={rule.active}
                                onChange={() => toggleRuleActive(rule)}
                              />
                              <span className="switch-track" />
                            </label>
                            <button
                              className="btn btn-ghost"
                              onClick={() => openEditRule(rule)}
                              title="Editar regla"
                            >
                              <Pencil size={15} />
                            </button>
                            <button
                              className="btn btn-danger-ghost"
                              onClick={() => handleDeleteRule(rule)}
                              title="Eliminar regla"
                            >
                              <Trash2 size={15} />
                            </button>
                          </div>
                        </div>

                        <div className="keyword-chips">
                          {(rule.keywords || []).map((kw) => (
                            <span key={kw} className="chip">
                              {kw}
                            </span>
                          ))}
                          {rule.publicReplyEnabled && (
                            <span className="chip chip-neutral">+ Respuesta pública</span>
                          )}
                          {rule.linkButtonUrl && (
                            <span className="chip chip-neutral">
                              <Link2 size={12} /> {rule.linkButtonTitle || 'Botón link'}
                            </span>
                          )}
                        </div>

                        <div className="rule-dm-preview">{rule.dmMessage}</div>
                      </article>
                    ))}
                  </div>
                )}
              </section>

              <aside className="card">
                <div className="card-header">
                  <div>
                    <h2 className="card-title">
                      <Play size={18} />
                      Simulador de comentarios
                    </h2>
                    <p className="card-subtitle">
                      Probá cómo responden tus reglas antes de publicarlo en Instagram.
                    </p>
                  </div>
                </div>

                <form className="form-grid" onSubmit={handleSimulate}>
                  <div className="field">
                    <label htmlFor="sim-user">Usuario de prueba</label>
                    <input
                      id="sim-user"
                      className="input"
                      value={simUser}
                      onChange={(e) => setSimUser(e.target.value)}
                      placeholder="ej: maria_ok"
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="sim-comment">Comentario simulado</label>
                    <input
                      id="sim-comment"
                      className="input"
                      value={simComment}
                      onChange={(e) => setSimComment(e.target.value)}
                      placeholder="ej: Hola! quiero info porfa"
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="sim-media">Publicación (opcional)</label>
                    <input
                      id="sim-media"
                      className="input"
                      value={simMediaId}
                      onChange={(e) => setSimMediaId(e.target.value)}
                      placeholder="ALL o ID del post"
                    />
                  </div>
                  <button className="btn btn-dark" type="submit" disabled={simLoading}>
                    <Send size={15} />
                    {simLoading ? 'Probando...' : 'Probar coincidencia'}
                  </button>
                </form>

                {simResult && (
                  <div style={{ marginTop: 18 }}>
                    {simResult.matched ? (
                      <div className="phone-preview">
                        <div className="phone-header">
                          <div className="phone-avatar">IG</div>
                          <div>
                            <div>Regla: {simResult.automationName}</div>
                            <div style={{ fontSize: 11.5, color: '#94a3b8' }}>
                              Palabra detectada: “{simResult.matchedKeyword}”
                            </div>
                          </div>
                        </div>
                        <div className="dm-bubble">
                          {simResult.renderedDm}
                          {simResult.linkButtonUrl && (
                            <div className="dm-cta">
                              {simResult.linkButtonTitle || 'Ver enlace'}
                            </div>
                          )}
                        </div>
                        {simResult.publicReplyEnabled && simResult.renderedPublicReply && (
                          <div className="comment-preview">
                            <strong>Respuesta pública al comentario:</strong>
                            <div style={{ marginTop: 4 }}>{simResult.renderedPublicReply}</div>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="alert alert-info" style={{ marginBottom: 0 }}>
                        Ninguna regla activa coincidió con ese comentario. Verificá que la regla
                        esté activada y contenga la palabra clave.
                      </div>
                    )}
                  </div>
                )}
              </aside>
            </div>
          </>
        )}

        {tab === 'connection' && (
          <div className="main-grid">
            <div className="form-grid" style={{ gap: 20 }}>
              <section className="card">
                <div className="card-header">
                  <div>
                    <h2 className="card-title">
                      <ShieldCheck size={18} />
                      1. Datos del Webhook 24/7 para Meta
                    </h2>
                    <p className="card-subtitle">
                      Pegá esta URL y este Verify Token en la configuración de Webhooks de tu Meta
                      App (producto Instagram → campo <code>comments</code>).
                    </p>
                  </div>
                </div>

                {!user ? (
                  <div className="alert alert-info" style={{ marginBottom: 0 }}>
                    <div>
                      Iniciá sesión con Google para generar tu <strong>Verify Token</strong>{' '}
                      personal y guardar la conexión de Instagram.
                    </div>
                    <button className="btn btn-dark btn-sm" onClick={() => ensureSignedIn()}>
                      <LogIn size={14} />
                      Iniciar sesión
                    </button>
                  </div>
                ) : (
                  <div className="form-grid">
                    <div className="field">
                      <label>Callback URL (URL de Webhook)</label>
                      <div className="copy-box">
                        <code>{webhookUrl}</code>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => copyText('url', webhookUrl)}
                        >
                          {copiedKey === 'url' ? <Check size={14} /> : <Copy size={14} />}
                          {copiedKey === 'url' ? 'Copiada' : 'Copiar'}
                        </button>
                      </div>
                    </div>

                    <div className="field">
                      <label>Verify Token (Token de verificación)</label>
                      <div className="copy-box">
                        <code>{config?.webhookVerifyToken || 'Generando...'}</code>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => copyText('token', config?.webhookVerifyToken || '')}
                          disabled={!config?.webhookVerifyToken}
                        >
                          {copiedKey === 'token' ? <Check size={14} /> : <Copy size={14} />}
                          {copiedKey === 'token' ? 'Copiado' : 'Copiar'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={handleRotateToken}
                          title="Generar un nuevo token"
                        >
                          <RefreshCw size={14} />
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </section>

              <section className="card">
                <div className="card-header">
                  <div>
                    <h2 className="card-title">
                      <Instagram size={18} />
                      2. Credenciales de la cuenta de Instagram de tu clienta
                    </h2>
                    <p className="card-subtitle">
                      Se guardan de forma segura en el servidor y nunca se exponen al navegador.
                    </p>
                  </div>
                  {config?.connected && config.instagramUsername && (
                    <span className="badge badge-ok">
                      <CheckCircle2 size={13} /> @{config.instagramUsername}
                    </span>
                  )}
                </div>

                <form
                  className="form-grid"
                  onSubmit={(e) => handleSaveConfig(e, true)}
                >
                  <div className="field">
                    <label htmlFor="cfg-token">
                      <span>Access Token de Instagram (Meta App)</span>
                      {config?.hasAccessToken && (
                        <span className="badge badge-ok">Guardado ({config.accessTokenHint})</span>
                      )}
                    </label>
                    <input
                      id="cfg-token"
                      type="password"
                      className="input"
                      value={accessTokenInput}
                      onChange={(e) => setAccessTokenInput(e.target.value)}
                      placeholder={
                        config?.hasAccessToken
                          ? 'Dejá vacío para mantener el token guardado o pegá uno nuevo'
                          : 'Pegá el token generado en Meta Developers (Instagram API setup)'
                      }
                    />
                    <span className="field-hint">
                      Acepta tanto token de <strong>Instagram Login</strong> como token de{' '}
                      <strong>Unified / Facebook Login</strong> (se detecta automáticamente al
                      probar).
                    </span>
                  </div>

                  <div className="field-row">
                    <div className="field">
                      <label htmlFor="cfg-secret">
                        <span>Instagram App Secret</span>
                        {config?.hasAppSecret && (
                          <span className="badge badge-ok">Guardado</span>
                        )}
                      </label>
                      <input
                        id="cfg-secret"
                        type="password"
                        className="input"
                        value={appSecretInput}
                        onChange={(e) => setAppSecretInput(e.target.value)}
                        placeholder={
                          config?.hasAppSecret
                            ? 'Guardado (vacío para conservar)'
                            : 'Para validar la firma X-Hub-Signature-256'
                        }
                      />
                    </div>

                    <div className="field">
                      <label htmlFor="cfg-fb-secret">
                        <span>Facebook App Secret (opcional)</span>
                        {config?.hasFacebookAppSecret && (
                          <span className="badge badge-ok">Guardado</span>
                        )}
                      </label>
                      <input
                        id="cfg-fb-secret"
                        type="password"
                        className="input"
                        value={facebookAppSecretInput}
                        onChange={(e) => setFacebookAppSecretInput(e.target.value)}
                        placeholder="En Configuración básica → Clave secreta"
                      />
                    </div>
                  </div>

                  <div className="field-row">
                    <div className="field">
                      <label htmlFor="cfg-host">Tipo de API de Meta</label>
                      <select
                        id="cfg-host"
                        className="select"
                        value={apiHost}
                        onChange={(e) =>
                          setApiHost(e.target.value === 'facebook' ? 'facebook' : 'instagram')
                        }
                      >
                        <option value="instagram">Instagram Login (recomendado)</option>
                        <option value="facebook">Facebook / Unified Login</option>
                      </select>
                    </div>

                    <div className="field">
                      <label htmlFor="cfg-ig-id">ID de cuenta de Instagram (auto-detectado)</label>
                      <input
                        id="cfg-ig-id"
                        className="input"
                        value={accountIdInput}
                        onChange={(e) => setAccountIdInput(e.target.value)}
                        placeholder="Se completa solo al probar la conexión"
                      />
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 4 }}>
                    <button className="btn btn-primary" type="submit" disabled={savingConfig}>
                      <CheckCircle2 size={16} />
                      {savingConfig ? 'Verificando...' : 'Guardar y probar conexión'}
                    </button>
                    <button
                      className="btn btn-secondary"
                      type="button"
                      disabled={savingConfig}
                      onClick={(e) => handleSaveConfig(e, false)}
                    >
                      Solo guardar
                    </button>
                    {config?.connected && (
                      <button
                        className="btn btn-secondary"
                        type="button"
                        disabled={loadingPosts}
                        onClick={handleSyncPosts}
                      >
                        <RefreshCw size={15} />
                        {loadingPosts ? 'Cargando...' : 'Sincronizar publicaciones'}
                      </button>
                    )}
                  </div>
                </form>
              </section>
            </div>

            <aside className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Guía paso a paso (Meta App gratis)</h2>
                  <p className="card-subtitle">
                    La cuenta de Instagram de tu clienta debe ser <strong>Profesional</strong>{' '}
                    (Empresa o Creador).
                  </p>
                </div>
              </div>

              <ol className="steps-list">
                <li>
                  <strong>Creá una App gratuita en Meta:</strong> entrá a{' '}
                  <a
                    href="https://developers.facebook.com/apps"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    developers.facebook.com/apps
                  </a>{' '}
                  → Crear app → tipo <strong>Negocios (Business)</strong> → caso de uso{' '}
                  <strong>Administrar mensajes y contenido en Instagram</strong>.
                </li>
                <li>
                  <strong>Agregá la cuenta de tu clienta:</strong> dentro del producto{' '}
                  <em>Instagram → Configuración de la API con inicio de sesión de Instagram</em>{' '}
                  (o <em>Roles de la app → Testers de Instagram</em>), invitá el usuario de
                  Instagram de tu clienta y <strong>aceptá la invitación</strong> desde la app de
                  Instagram (Configuración → Apps y sitios web → Invitaciones de tester).
                </li>
                <li>
                  <strong>Generá el Access Token:</strong> en la misma pantalla de configuración de
                  la API de Instagram, hacé clic en <strong>Generar token</strong> iniciando sesión
                  con la cuenta de tu clienta y pegalo en el campo <em>Access Token</em> de acá al
                  lado.
                </li>
                <li>
                  <strong>Configurá el Webhook 24/7:</strong> en la sección <em>Webhooks</em> del
                  producto Instagram, pegá la <strong>Callback URL</strong> y el{' '}
                  <strong>Verify Token</strong> de arriba, verificá y suscribite al campo{' '}
                  <code>comments</code>.
                </li>
                <li>
                  <strong>Copiá el App Secret y probá:</strong> pegá el{' '}
                  <em>Instagram App Secret</em> (y el <em>Facebook App Secret</em> de Configuración
                  básica), presioná <strong>Guardar y probar conexión</strong> y comentá una
                  palabra clave desde otra cuenta para ver llegar el DM al instante.
                </li>
              </ol>
            </aside>
          </div>
        )}

        {tab === 'backfill' && (
          <div className="form-grid" style={{ gap: 20 }}>
            <section className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">
                    <History size={18} />
                    Responder comentarios anteriores (sin repetir los que ya respondiste)
                  </h2>
                  <p className="card-subtitle">
                    Escaneá una publicación que ya tiene comentarios: el sistema detecta y{' '}
                    <strong>omite automáticamente los comentarios a los que ya les respondiste vos</strong>{' '}
                    en Instagram o los que ya recibieron un DM.
                  </p>
                </div>
                {config?.connected && (
                  <button
                    className="btn btn-secondary btn-sm"
                    type="button"
                    onClick={handleSyncPosts}
                    disabled={loadingPosts}
                  >
                    <RefreshCw size={14} />
                    {loadingPosts ? 'Cargando posts...' : 'Actualizar publicaciones'}
                  </button>
                )}
              </div>

              <form className="form-grid" onSubmit={handleScanBackfill}>
                {posts.length > 0 && (
                  <div className="field">
                    <label>1. Elegí la publicación de tu clienta</label>
                    <div className="post-picker-grid">
                      {posts.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          className={`post-option ${bfMediaId === p.id ? 'selected' : ''}`}
                          onClick={() => setBfMediaId(p.id)}
                        >
                          {p.mediaUrl && <img className="post-thumb" src={p.mediaUrl} alt="" />}
                          <span className="post-caption">
                            {p.caption || `Sin texto (${p.mediaType})`}
                          </span>
                          <span style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>
                            💬 {p.commentsCount} comentarios
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="field-row">
                  <div className="field">
                    <label htmlFor="bf-media">Media ID de la publicación</label>
                    <input
                      id="bf-media"
                      className="input"
                      value={bfMediaId}
                      onChange={(e) => setBfMediaId(e.target.value)}
                      placeholder="Elegí una publicación arriba o pegá su ID"
                      required
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="bf-rule">Regla a aplicar</label>
                    <select
                      id="bf-rule"
                      className="select"
                      value={bfAutomationId}
                      onChange={(e) => setBfAutomationId(e.target.value)}
                    >
                      <option value="ALL">Todas las reglas activas</option>
                      {automations.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name} ({(a.keywords || []).slice(0, 3).join(', ')})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13.5, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={bfSkipDuplicates}
                    onChange={(e) => setBfSkipDuplicates(e.target.checked)}
                  />
                  <span>
                    Enviar como máximo <strong>1 DM por persona</strong> en esta publicación (si
                    alguien comentó dos veces, se omite el repetido)
                  </span>
                </label>

                <div className="alert alert-info" style={{ marginBottom: 0 }}>
                  <div>
                    <strong>Protección de la cuenta:</strong> Meta permite enviar DM privado solo a
                    comentarios de los <strong>últimos 7 días</strong>. Los envíos se hacen en{' '}
                    <strong>tandas seguras de hasta 25 mensajes</strong> con pausa automática para
                    evitar bloqueos de Instagram.
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <button className="btn btn-primary" type="submit" disabled={bfScanning}>
                    <RefreshCw size={15} />
                    {bfScanning ? 'Escaneando comentarios...' : 'Escanear comentarios del post'}
                  </button>
                </div>
              </form>
            </section>

            {bfScanResult && (
              <>
                <section className="stats-grid" style={{ marginBottom: 0 }}>
                  <div className="stat-card">
                    <div className="stat-label">Total escaneados</div>
                    <div className="stat-value">{bfScanResult.summary.total}</div>
                  </div>
                  <div className="stat-card">
                    <div className="stat-label">Listos para enviar</div>
                    <div className="stat-value" style={{ color: 'var(--green)' }}>
                      {bfScanResult.summary.ready}
                    </div>
                  </div>
                  <div className="stat-card">
                    <div className="stat-label">Ya respondidos por vos (omitidos)</div>
                    <div className="stat-value" style={{ color: 'var(--amber)' }}>
                      {bfScanResult.summary.repliedByOwner}
                    </div>
                  </div>
                  <div className="stat-card">
                    <div className="stat-label">Sin palabra clave / +7 días / enviados</div>
                    <div className="stat-value" style={{ color: 'var(--text-muted)' }}>
                      {bfScanResult.summary.noMatch +
                        bfScanResult.summary.expired7d +
                        bfScanResult.summary.alreadySent}
                    </div>
                  </div>
                </section>

                <section className="card">
                  <div className="card-header">
                    <div>
                      <h2 className="card-title">
                        Comentarios pendientes de respuesta ({bfScanResult.readyItems.length})
                      </h2>
                      <p className="card-subtitle">
                        Revisá la lista. Podés destildar cualquiera que no quieras responder. Cada
                        clic envía hasta 25 DMs de forma segura.
                      </p>
                    </div>
                    {bfScanResult.readyItems.length > 0 && (
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={toggleAllBackfill}
                        >
                          {bfSelectedIds.length === bfScanResult.readyItems.length
                            ? 'Destildar todos'
                            : 'Seleccionar todos'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-primary"
                          disabled={bfSending || bfSelectedIds.length === 0}
                          onClick={handleSendBackfillBatch}
                        >
                          <Send size={15} />
                          {bfSending
                            ? 'Enviando tanda...'
                            : `Enviar tanda (${Math.min(bfSelectedIds.length, 25)} de ${bfSelectedIds.length})`}
                        </button>
                      </div>
                    )}
                  </div>

                  {bfSendResult && (
                    <div
                      className={`alert ${bfSendResult.rateLimited ? 'alert-error' : 'alert-success'}`}
                    >
                      <div>
                        <strong>Resultado de la tanda:</strong> {bfSendResult.sent} enviados,{' '}
                        {bfSendResult.skipped} omitidos, {bfSendResult.failed} con error.
                        {bfSendResult.rateLimitMessage ? ` ${bfSendResult.rateLimitMessage}` : ''}
                      </div>
                    </div>
                  )}

                  {bfScanResult.readyItems.length === 0 ? (
                    <div className="empty-state">
                      <CheckCircle2 size={34} />
                      <h3>No quedan comentarios pendientes</h3>
                      <p>
                        Todos los comentarios con palabra clave de los últimos 7 días ya fueron
                        respondidos por vos o ya recibieron su DM.
                        {bfScanResult.summary.expired7d > 0
                          ? ` (${bfScanResult.summary.expired7d} comentarios tienen más de 7 días y Meta no permite enviarles DM privado.)`
                          : ''}
                      </p>
                    </div>
                  ) : (
                    <div className="log-table-wrap">
                      <table className="log-table">
                        <thead>
                          <tr>
                            <th style={{ width: 36 }}>
                              <input
                                type="checkbox"
                                checked={bfSelectedIds.length === bfScanResult.readyItems.length}
                                onChange={toggleAllBackfill}
                                aria-label="Seleccionar todos"
                              />
                            </th>
                            <th>Usuario</th>
                            <th>Comentario</th>
                            <th>Palabra / Regla</th>
                            <th>DM que se enviará</th>
                          </tr>
                        </thead>
                        <tbody>
                          {bfScanResult.readyItems.map((item) => (
                            <tr key={item.commentId}>
                              <td>
                                <input
                                  type="checkbox"
                                  checked={bfSelectedIds.includes(item.commentId)}
                                  onChange={() => toggleBackfillId(item.commentId)}
                                  aria-label={`Seleccionar comentario de ${item.commenterUsername}`}
                                />
                              </td>
                              <td>
                                <strong>@{item.commenterUsername}</strong>
                                <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                                  {formatDate(item.timestamp)}
                                </div>
                              </td>
                              <td style={{ maxWidth: 230 }}>{item.commentText}</td>
                              <td>
                                <div style={{ fontWeight: 600 }}>{item.automationName}</div>
                                <span className="chip" style={{ marginTop: 4 }}>
                                  {item.matchedKeyword}
                                </span>
                              </td>
                              <td style={{ maxWidth: 280, fontSize: 12.5, color: 'var(--text-muted)' }}>
                                {item.dmPreview}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              </>
            )}
          </div>
        )}

        {tab === 'logs' && (
          <section className="card">
            <div className="card-header">
              <div>
                <h2 className="card-title">
                  <Activity size={18} />
                  Historial de comentarios y DMs enviados
                </h2>
                <p className="card-subtitle">
                  Registro en tiempo real de cada comentario que activó una regla.
                </p>
              </div>
            </div>

            {logs.length === 0 ? (
              <div className="empty-state">
                <Activity size={34} />
                <h3>Todavía no hay actividad registrada</h3>
                <p>
                  Cuando alguien comente una palabra clave en el Instagram de tu clienta, vas a ver
                  acá el comentario, la regla aplicada y el estado del DM al instante.
                </p>
              </div>
            ) : (
              <div className="log-table-wrap">
                <table className="log-table">
                  <thead>
                    <tr>
                      <th>Fecha</th>
                      <th>Usuario</th>
                      <th>Comentario</th>
                      <th>Regla / Palabra</th>
                      <th>DM privado</th>
                      <th>Resp. pública</th>
                    </tr>
                  </thead>
                  <tbody>
                    {logs.map((item) => (
                      <tr key={item.id}>
                        <td style={{ whiteSpace: 'nowrap' }}>{formatDate(item.createdAt)}</td>
                        <td>
                          <strong>@{item.commenterUsername || 'usuario'}</strong>
                        </td>
                        <td style={{ maxWidth: 280 }}>
                          <div>{item.commentText}</div>
                          {item.errorMessage && (
                            <div style={{ color: 'var(--red)', fontSize: 12, marginTop: 4 }}>
                              {item.errorMessage}
                            </div>
                          )}
                        </td>
                        <td>
                          <div style={{ fontWeight: 600 }}>{item.automationName}</div>
                          <span className="chip" style={{ marginTop: 4 }}>
                            {item.matchedKeyword}
                          </span>
                        </td>
                        <td>
                          <span
                            className={`badge ${
                              item.dmStatus === 'SENT'
                                ? 'badge-ok'
                                : item.dmStatus === 'FAILED'
                                ? 'badge-err'
                                : 'badge-muted'
                            }`}
                          >
                            {item.dmStatus === 'SENT'
                              ? 'Enviado'
                              : item.dmStatus === 'FAILED'
                              ? 'Error'
                              : item.dmStatus}
                          </span>
                        </td>
                        <td>
                          <span
                            className={`badge ${
                              item.publicReplyStatus === 'SENT'
                                ? 'badge-ok'
                                : item.publicReplyStatus === 'FAILED'
                                ? 'badge-err'
                                : 'badge-muted'
                            }`}
                          >
                            {item.publicReplyStatus === 'SENT'
                              ? 'Respondido'
                              : item.publicReplyStatus === 'SKIPPED'
                              ? 'No aplica'
                              : item.publicReplyStatus === 'FAILED'
                              ? 'Error'
                              : item.publicReplyStatus}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}
      </main>

      {modalOpen && (
        <div className="modal-backdrop" onClick={() => setModalOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h2 className="card-title">
                {draft.id ? 'Editar automatización' : 'Nueva automatización'}
              </h2>
              <button
                className="btn btn-ghost btn-sm"
                onClick={() => setModalOpen(false)}
                aria-label="Cerrar"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveRule}>
              <div className="modal-body">
                <div className="form-grid">
                  <div className="field">
                    <label htmlFor="rule-name">Nombre de la campaña</label>
                    <input
                      id="rule-name"
                      className="input"
                      maxLength={100}
                      value={draft.name}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                      placeholder="Ej: Envío de catálogo / Lista de precios"
                      required
                    />
                  </div>

                  <div className="field">
                    <label>
                      <span>¿En qué publicación aplica?</span>
                      {config?.connected && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={handleSyncPosts}
                          disabled={loadingPosts}
                        >
                          <RefreshCw size={13} />
                          {loadingPosts ? 'Cargando...' : 'Cargar posts de Instagram'}
                        </button>
                      )}
                    </label>
                    <select
                      className="select"
                      value={draft.mediaId === 'ALL' ? 'ALL' : 'SPECIFIC'}
                      onChange={(e) => {
                        if (e.target.value === 'ALL') {
                          setDraft({
                            ...draft,
                            mediaId: 'ALL',
                            mediaLabel: 'Todas las publicaciones y Reels',
                          });
                        } else {
                          setDraft({
                            ...draft,
                            mediaId: posts[0]?.id || '',
                            mediaLabel: posts[0]?.caption?.slice(0, 60) || 'Publicación específica',
                          });
                        }
                      }}
                    >
                      <option value="ALL">Todas las publicaciones y Reels</option>
                      <option value="SPECIFIC">Una publicación o Reel específico</option>
                    </select>

                    {draft.mediaId !== 'ALL' && (
                      <>
                        {posts.length > 0 && (
                          <div className="post-picker-grid">
                            {posts.map((p) => (
                              <button
                                key={p.id}
                                type="button"
                                className={`post-option ${draft.mediaId === p.id ? 'selected' : ''}`}
                                onClick={() =>
                                  setDraft({
                                    ...draft,
                                    mediaId: p.id,
                                    mediaLabel: p.caption?.slice(0, 60) || `Post ${p.id}`,
                                  })
                                }
                              >
                                {p.mediaUrl && <img className="post-thumb" src={p.mediaUrl} alt="" />}
                                <span className="post-caption">
                                  {p.caption || `Sin texto (${p.mediaType})`}
                                </span>
                              </button>
                            ))}
                          </div>
                        )}
                        <input
                          className="input"
                          value={draft.mediaId}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              mediaId: e.target.value,
                              mediaLabel: e.target.value || 'Publicación específica',
                            })
                          }
                          placeholder="Pegá el Media ID del post o elegilo arriba"
                        />
                      </>
                    )}
                  </div>

                  <div className="field-row">
                    <div className="field">
                      <label htmlFor="rule-kw">Palabras clave (separadas por coma)</label>
                      <input
                        id="rule-kw"
                        className="input"
                        value={draft.keywordsInput}
                        onChange={(e) => setDraft({ ...draft, keywordsInput: e.target.value })}
                        placeholder="INFO, PRECIO, QUIERO"
                        required
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="rule-match">Tipo de coincidencia</label>
                      <select
                        id="rule-match"
                        className="select"
                        value={draft.matchType}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            matchType: e.target.value === 'EXACT' ? 'EXACT' : 'CONTAINS',
                          })
                        }
                      >
                        <option value="CONTAINS">Contiene la palabra (recomendado)</option>
                        <option value="EXACT">Palabra exacta</option>
                      </select>
                    </div>
                  </div>

                  <div className="field">
                    <label htmlFor="rule-dm">
                      <span>Mensaje privado (DM)</span>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() =>
                          setDraft({ ...draft, dmMessage: `${draft.dmMessage} {username}`.trim() })
                        }
                      >
                        + Insertar {'{username}'}
                      </button>
                    </label>
                    <textarea
                      id="rule-dm"
                      className="textarea"
                      maxLength={1000}
                      value={draft.dmMessage}
                      onChange={(e) => setDraft({ ...draft, dmMessage: e.target.value })}
                      placeholder="¡Hola {username}! Te paso el enlace con los precios..."
                      required
                    />
                  </div>

                  <div className="field-row">
                    <div className="field">
                      <label htmlFor="rule-btn-title">Botón con enlace (opcional, máx. 20 car.)</label>
                      <input
                        id="rule-btn-title"
                        className="input"
                        maxLength={20}
                        value={draft.linkButtonTitle}
                        onChange={(e) => setDraft({ ...draft, linkButtonTitle: e.target.value })}
                        placeholder="Ej: Ver Catálogo"
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="rule-btn-url">URL del botón (opcional)</label>
                      <input
                        id="rule-btn-url"
                        className="input"
                        maxLength={500}
                        value={draft.linkButtonUrl}
                        onChange={(e) => setDraft({ ...draft, linkButtonUrl: e.target.value })}
                        placeholder="https://wa.me/549..."
                      />
                    </div>
                  </div>

                  <div className="field">
                    <label>
                      <span>Responder también el comentario en público</span>
                      <label className="switch">
                        <input
                          type="checkbox"
                          checked={draft.publicReplyEnabled}
                          onChange={(e) =>
                            setDraft({ ...draft, publicReplyEnabled: e.target.checked })
                          }
                        />
                        <span className="switch-track" />
                      </label>
                    </label>
                    {draft.publicReplyEnabled && (
                      <>
                        <input
                          className="input"
                          maxLength={500}
                          value={draft.publicReplyMessage}
                          onChange={(e) =>
                            setDraft({ ...draft, publicReplyMessage: e.target.value })
                          }
                          placeholder="¡Te escribí por privado! 📩 | ¡Revisá tus DMs! ✨"
                        />
                        <span className="field-hint">
                          Tip: separá varias respuestas con <code>|</code> para que Instagram alterne
                          automáticamente entre ellas.
                        </span>
                      </>
                    )}
                  </div>
                </div>

                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 8, color: 'var(--text-muted)' }}>
                    Vista previa en Instagram
                  </div>
                  <div className="phone-preview">
                    <div className="phone-header">
                      <div className="phone-avatar">IG</div>
                      <div>{config?.instagramUsername ? `@${config.instagramUsername}` : '@tu_clienta'}</div>
                    </div>
                    <div className="dm-bubble">
                      {previewDm(draft.dmMessage || 'Escribí tu mensaje privado...')}
                      {draft.linkButtonUrl.trim() && (
                        <div className="dm-cta">
                          {draft.linkButtonTitle.trim() || 'Abrir enlace'}
                        </div>
                      )}
                    </div>
                    {draft.publicReplyEnabled && draft.publicReplyMessage.trim() && (
                      <div className="comment-preview">
                        <strong>Respuesta pública:</strong>
                        <div style={{ marginTop: 4 }}>
                          {previewDm(draft.publicReplyMessage.split('|')[0] || '')}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className="modal-foot">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setModalOpen(false)}
                >
                  Cancelar
                </button>
                <button type="submit" className="btn btn-primary" disabled={savingRule}>
                  {savingRule ? 'Guardando...' : draft.id ? 'Guardar cambios' : 'Crear regla'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
