import express from 'express';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import {
  getMediaCommentsWithReplies,
  listInstagramMedia,
  matchKeyword,
  parseCommentEvents,
  pickPublicReplyVariation,
  renderTemplate,
  sendCommentReply,
  sendPrivateReply,
  verifyMetaCredentials,
  verifyWebhookSignature,
} from './lib/meta.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const firebaseConfig = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'firebase-applet-config.json'), 'utf8')
);

const adminApp = getApps().length
  ? getApps()[0]
  : initializeApp({ projectId: firebaseConfig.projectId });
const adminAuth = getAuth(adminApp);
const db = getFirestore(adminApp, firebaseConfig.firestoreDatabaseId);

const app = express();
app.set('trust proxy', true);

function generateVerifyToken() {
  return 'indunor_' + randomBytes(16).toString('hex');
}

function maskSecret(val) {
  if (!val || typeof val !== 'string') return '';
  if (val.length <= 6) return '••••••';
  return `${val.slice(0, 4)}••••${val.slice(-4)}`;
}

function sanitizeConfig(docData, ownerId) {
  return {
    ownerId,
    apiHost: docData?.apiHost || 'instagram',
    instagramAccountId: docData?.instagramAccountId || '',
    instagramUsername: docData?.instagramUsername || '',
    profilePictureUrl: docData?.profilePictureUrl || '',
    hasAccessToken: Boolean(docData?.accessToken),
    accessTokenHint: maskSecret(docData?.accessToken),
    hasAppSecret: Boolean(docData?.appSecret),
    appSecretHint: maskSecret(docData?.appSecret),
    hasFacebookAppSecret: Boolean(docData?.facebookAppSecret),
    facebookAppSecretHint: maskSecret(docData?.facebookAppSecret),
    webhookVerifyToken: docData?.webhookVerifyToken || '',
    connected: Boolean(docData?.connected),
    lastVerifiedAt: docData?.lastVerifiedAt || '',
    updatedAt: docData?.updatedAt || '',
  };
}

async function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Iniciá sesión con Google para continuar.' });
  }
  const idToken = header.slice(7).trim();
  if (!idToken) {
    return res.status(401).json({ error: 'Token de autenticación faltante.' });
  }
  try {
    const decoded = await adminAuth.verifyIdToken(idToken);
    req.user = decoded;
    return next();
  } catch (err) {
    console.error('Auth verification failed:', err?.message || err);
    return res.status(401).json({ error: 'Sesión inválida o expirada. Volvé a iniciar sesión.' });
  }
}

function selectMatchingRule(automations, mediaId, originalMediaId, commentText) {
  const activeRules = automations.filter((rule) => rule.active !== false);
  const specificRules = activeRules.filter(
    (rule) =>
      rule.mediaId &&
      rule.mediaId !== 'ALL' &&
      (rule.mediaId === mediaId || (originalMediaId && rule.mediaId === originalMediaId))
  );
  const globalRules = activeRules.filter((rule) => !rule.mediaId || rule.mediaId === 'ALL');

  for (const rule of [...specificRules, ...globalRules]) {
    const matchedKeyword = matchKeyword(commentText, rule.keywords || [], rule.matchType || 'CONTAINS');
    if (matchedKeyword) {
      return { rule, matchedKeyword };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Public Meta Webhook (24/7 GET challenge & POST comment events)
// Must be mounted BEFORE express.json() so raw body bytes stay intact for HMAC.
// ---------------------------------------------------------------------------
app.get('/api/webhook', async (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode !== 'subscribe' || !token || !challenge) {
    return res.status(403).send('Verification failed');
  }

  try {
    const snap = await db
      .collection('instagramConfigs')
      .where('webhookVerifyToken', '==', String(token))
      .limit(1)
      .get();

    if (snap.empty) {
      return res.status(403).send('Invalid verify token');
    }

    return res.status(200).type('text/plain').send(String(challenge));
  } catch (err) {
    console.error('Webhook GET verification error:', err);
    return res.status(500).send('Verification error');
  }
});

app.post('/api/webhook', express.raw({ type: '*/*', limit: '2mb' }), async (req, res) => {
  const rawBody = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body || '');
  const signature = req.headers['x-hub-signature-256'] || null;

  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return res.status(400).json({ error: 'Invalid JSON payload' });
  }

  const events = parseCommentEvents(payload);
  if (events.length === 0) {
    return res.status(200).json({ received: true, processed: 0 });
  }

  const results = [];
  for (const event of events) {
    try {
      const cfgSnap = await db
        .collection('instagramConfigs')
        .where('instagramAccountId', '==', event.instagramAccountId)
        .limit(1)
        .get();

      if (cfgSnap.empty) {
        results.push({ commentId: event.commentId, status: 'unconfigured_account' });
        continue;
      }

      const cfgDoc = cfgSnap.docs[0];
      const cfg = cfgDoc.data();
      const ownerId = cfg.ownerId || cfgDoc.id;

      const secrets = [cfg.appSecret, cfg.facebookAppSecret].filter(Boolean);
      if (secrets.length > 0 && !verifyWebhookSignature(rawBody, signature, secrets)) {
        console.warn('Invalid webhook signature for account:', event.instagramAccountId);
        return res.status(401).json({ error: 'Invalid signature' });
      }

      if (!cfg.accessToken) {
        results.push({ commentId: event.commentId, status: 'missing_access_token' });
        continue;
      }

      const autoSnap = await db
        .collection('automations')
        .where('ownerId', '==', ownerId)
        .get();

      const automations = autoSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const match = selectMatchingRule(
        automations,
        event.mediaId,
        event.originalMediaId,
        event.commentText
      );

      if (!match) {
        results.push({ commentId: event.commentId, status: 'no_keyword_match' });
        continue;
      }

      const { rule, matchedKeyword } = match;
      const safeDocId = `${ownerId}_${event.commentId}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
      const logRef = db.collection('webhookLogs').doc(safeDocId);
      const nowIso = new Date().toISOString();

      try {
        await logRef.create({
          ownerId,
          commentId: event.commentId,
          automationId: rule.id,
          automationName: String(rule.name || 'Regla sin nombre').slice(0, 100),
          instagramAccountId: event.instagramAccountId,
          mediaId: event.mediaId,
          commenterUsername: event.commenterUsername || 'usuario',
          commentText: event.commentText.slice(0, 1000),
          matchedKeyword: String(matchedKeyword).slice(0, 60),
          dmStatus: 'PENDING',
          publicReplyStatus: rule.publicReplyEnabled ? 'PENDING' : 'SKIPPED',
          errorMessage: '',
          createdAt: nowIso,
        });
      } catch (dupErr) {
        if (dupErr?.code === 6 || String(dupErr?.message || '').includes('ALREADY_EXISTS')) {
          results.push({ commentId: event.commentId, status: 'duplicate_skipped' });
          continue;
        }
        throw dupErr;
      }

      let dmStatus = 'FAILED';
      let publicReplyStatus = rule.publicReplyEnabled ? 'FAILED' : 'SKIPPED';
      const errors = [];

      const dmText = renderTemplate(rule.dmMessage, {
        username: event.commenterUsername,
      });

      try {
        await sendPrivateReply({
          accessToken: cfg.accessToken,
          apiHost: cfg.apiHost || 'instagram',
          instagramAccountId: event.instagramAccountId,
          commentId: event.commentId,
          message: dmText,
          linkButtonTitle: rule.linkButtonTitle,
          linkButtonUrl: rule.linkButtonUrl,
        });
        dmStatus = 'SENT';
      } catch (dmErr) {
        console.error('Private reply failed:', dmErr?.message || dmErr);
        errors.push(`DM: ${dmErr?.message || 'Error al enviar mensaje privado'}`);
      }

      if (rule.publicReplyEnabled && rule.publicReplyMessage) {
        const publicText = pickPublicReplyVariation(rule.publicReplyMessage, {
          username: event.commenterUsername,
        });
        if (publicText) {
          try {
            await sendCommentReply({
              accessToken: cfg.accessToken,
              apiHost: cfg.apiHost || 'instagram',
              commentId: event.commentId,
              message: publicText,
            });
            publicReplyStatus = 'SENT';
          } catch (replyErr) {
            console.error('Public reply failed:', replyErr?.message || replyErr);
            errors.push(`Comentario: ${replyErr?.message || 'Error al responder comentario'}`);
          }
        } else {
          publicReplyStatus = 'SKIPPED';
        }
      }

      await logRef.update({
        dmStatus,
        publicReplyStatus,
        errorMessage: errors.join(' | ').slice(0, 1000),
      });

      if (dmStatus === 'SENT' || publicReplyStatus === 'SENT') {
        await db
          .collection('automations')
          .doc(rule.id)
          .update({
            triggerCount: FieldValue.increment(1),
            updatedAt: new Date().toISOString(),
          })
          .catch(() => {});
      }

      results.push({ commentId: event.commentId, dmStatus, publicReplyStatus });
    } catch (err) {
      console.error('Error processing webhook event:', err);
      results.push({ commentId: event.commentId, status: 'error' });
    }
  }

  return res.status(200).json({ received: true, processed: results.length, results });
});

app.use(express.json({ limit: '1mb' }));

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, timestamp: new Date().toISOString() });
});

// ---------------------------------------------------------------------------
// Authenticated workspace endpoints
// ---------------------------------------------------------------------------
app.get('/api/config', requireAuth, async (req, res) => {
  const ownerId = req.user.uid;
  try {
    const ref = db.collection('instagramConfigs').doc(ownerId);
    const snap = await ref.get();
    if (!snap.exists) {
      const initial = {
        ownerId,
        apiHost: 'instagram',
        instagramAccountId: '',
        instagramUsername: '',
        profilePictureUrl: '',
        accessToken: '',
        appSecret: '',
        facebookAppSecret: '',
        webhookVerifyToken: generateVerifyToken(),
        connected: false,
        lastVerifiedAt: '',
        updatedAt: new Date().toISOString(),
      };
      await ref.set(initial);
      return res.json(sanitizeConfig(initial, ownerId));
    }

    const data = snap.data();
    if (!data.webhookVerifyToken) {
      const token = generateVerifyToken();
      await ref.update({ webhookVerifyToken: token, updatedAt: new Date().toISOString() });
      data.webhookVerifyToken = token;
    }
    return res.json(sanitizeConfig(data, ownerId));
  } catch (err) {
    console.error('GET /api/config error:', err);
    return res.status(500).json({ error: 'No se pudo cargar la configuración de Instagram.' });
  }
});

app.post('/api/config', requireAuth, async (req, res) => {
  const ownerId = req.user.uid;
  const {
    apiHost,
    instagramAccountId,
    accessToken,
    appSecret,
    facebookAppSecret,
    testConnection,
  } = req.body || {};

  try {
    const ref = db.collection('instagramConfigs').doc(ownerId);
    const existingSnap = await ref.get();
    const existing = existingSnap.exists ? existingSnap.data() : {};

    const nextAccessToken =
      typeof accessToken === 'string' && accessToken.trim()
        ? accessToken.trim()
        : existing.accessToken || '';
    const nextAppSecret =
      typeof appSecret === 'string' && appSecret.trim()
        ? appSecret.trim()
        : existing.appSecret || '';
    const nextFbSecret =
      typeof facebookAppSecret === 'string' && facebookAppSecret.trim()
        ? facebookAppSecret.trim()
        : existing.facebookAppSecret || '';
    const nextApiHost = apiHost === 'facebook' ? 'facebook' : 'instagram';
    const nextAccountId =
      typeof instagramAccountId === 'string' && instagramAccountId.trim()
        ? instagramAccountId.trim()
        : existing.instagramAccountId || '';
    const webhookVerifyToken = existing.webhookVerifyToken || generateVerifyToken();

    const nowIso = new Date().toISOString();
    const updatePayload = {
      ownerId,
      apiHost: nextApiHost,
      instagramAccountId: nextAccountId,
      instagramUsername: existing.instagramUsername || '',
      profilePictureUrl: existing.profilePictureUrl || '',
      accessToken: nextAccessToken,
      appSecret: nextAppSecret,
      facebookAppSecret: nextFbSecret,
      webhookVerifyToken,
      connected: Boolean(existing.connected),
      lastVerifiedAt: existing.lastVerifiedAt || '',
      updatedAt: nowIso,
    };

    let verificationError = null;
    if (testConnection && nextAccessToken) {
      try {
        const verified = await verifyMetaCredentials({
          accessToken: nextAccessToken,
          preferredHost: nextApiHost,
          manualAccountId: nextAccountId || undefined,
        });
        updatePayload.apiHost = verified.apiHost;
        updatePayload.instagramAccountId = verified.instagramAccountId;
        updatePayload.instagramUsername = verified.instagramUsername;
        updatePayload.profilePictureUrl = verified.profilePictureUrl;
        updatePayload.connected = true;
        updatePayload.lastVerifiedAt = nowIso;
      } catch (err) {
        updatePayload.connected = false;
        verificationError = err?.message || 'Error al verificar credenciales con Meta.';
      }
    }

    await ref.set(updatePayload, { merge: true });

    if (verificationError) {
      return res.status(400).json({
        error: verificationError,
        config: sanitizeConfig(updatePayload, ownerId),
      });
    }

    return res.json({
      ok: true,
      config: sanitizeConfig(updatePayload, ownerId),
    });
  } catch (err) {
    console.error('POST /api/config error:', err);
    return res.status(500).json({ error: 'No se pudo guardar la configuración.' });
  }
});

app.post('/api/config/rotate-verify-token', requireAuth, async (req, res) => {
  const ownerId = req.user.uid;
  try {
    const ref = db.collection('instagramConfigs').doc(ownerId);
    const token = generateVerifyToken();
    const nowIso = new Date().toISOString();
    await ref.set(
      {
        ownerId,
        webhookVerifyToken: token,
        updatedAt: nowIso,
      },
      { merge: true }
    );
    const snap = await ref.get();
    return res.json({ ok: true, config: sanitizeConfig(snap.data(), ownerId) });
  } catch (err) {
    console.error('Rotate token error:', err);
    return res.status(500).json({ error: 'No se pudo regenerar el token.' });
  }
});

app.get('/api/instagram/posts', requireAuth, async (req, res) => {
  const ownerId = req.user.uid;
  try {
    const snap = await db.collection('instagramConfigs').doc(ownerId).get();
    if (!snap.exists || !snap.data()?.accessToken) {
      return res.status(400).json({
        error: 'Primero guardá el Access Token de Instagram en la pestaña Conexión.',
      });
    }
    const cfg = snap.data();
    const posts = await listInstagramMedia({
      accessToken: cfg.accessToken,
      apiHost: cfg.apiHost || 'instagram',
      instagramAccountId: cfg.instagramAccountId,
    });
    return res.json({ posts });
  } catch (err) {
    console.error('GET /api/instagram/posts error:', err);
    return res.status(400).json({
      error: err?.message || 'No se pudieron obtener las publicaciones de Instagram.',
    });
  }
});

app.post('/api/simulate', requireAuth, async (req, res) => {
  const ownerId = req.user.uid;
  const { commentText, commenterUsername, mediaId } = req.body || {};
  if (!commentText || !String(commentText).trim()) {
    return res.status(400).json({ error: 'Escribí un comentario de prueba.' });
  }
  try {
    const autoSnap = await db
      .collection('automations')
      .where('ownerId', '==', ownerId)
      .get();
    const automations = autoSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const match = selectMatchingRule(
      automations,
      String(mediaId || 'ALL'),
      undefined,
      String(commentText)
    );
    if (!match) {
      return res.json({ matched: false });
    }
    const { rule, matchedKeyword } = match;
    const username = String(commenterUsername || 'cliente_ejemplo').replace(/^@/, '');
    return res.json({
      matched: true,
      automationId: rule.id,
      automationName: rule.name,
      matchedKeyword,
      renderedDm: renderTemplate(rule.dmMessage, { username }),
      linkButtonTitle: rule.linkButtonTitle || '',
      linkButtonUrl: rule.linkButtonUrl || '',
      publicReplyEnabled: Boolean(rule.publicReplyEnabled),
      renderedPublicReply: rule.publicReplyEnabled
        ? pickPublicReplyVariation(rule.publicReplyMessage, { username })
        : '',
    });
  } catch (err) {
    console.error('POST /api/simulate error:', err);
    return res.status(500).json({ error: 'No se pudo ejecutar la simulación.' });
  }
});

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const RATE_LIMIT_CODES = new Set([4, 17, 368, 613, 80002]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

app.post('/api/backfill/scan', requireAuth, async (req, res) => {
  const ownerId = req.user.uid;
  const { mediaId, automationId, skipDuplicateUsers = true } = req.body || {};

  if (!mediaId || !String(mediaId).trim()) {
    return res.status(400).json({ error: 'Seleccioná una publicación o pegá su Media ID.' });
  }

  try {
    const cfgSnap = await db.collection('instagramConfigs').doc(ownerId).get();
    if (!cfgSnap.exists || !cfgSnap.data()?.accessToken) {
      return res.status(400).json({
        error: 'Primero conectá la cuenta de Instagram en la pestaña Conexión Instagram.',
      });
    }
    const cfg = cfgSnap.data();

    const autoSnap = await db.collection('automations').where('ownerId', '==', ownerId).get();
    let automations = autoSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    if (automationId && automationId !== 'ALL') {
      automations = automations.filter((a) => a.id === automationId);
    }
    if (automations.length === 0) {
      return res.status(400).json({
        error: 'Creá al menos una regla activa en Automatizaciones antes de escanear comentarios.',
      });
    }

    const [comments, logsSnap] = await Promise.all([
      getMediaCommentsWithReplies({
        accessToken: cfg.accessToken,
        apiHost: cfg.apiHost || 'instagram',
        mediaId: String(mediaId).trim(),
        maxComments: 500,
      }),
      db.collection('webhookLogs').where('ownerId', '==', ownerId).get(),
    ]);

    const sentCommentIds = new Set();
    const sentUsersOnMedia = new Set();
    for (const d of logsSnap.docs) {
      const log = d.data();
      if (log.dmStatus === 'SENT') {
        if (log.commentId) sentCommentIds.add(String(log.commentId));
        if (log.mediaId === String(mediaId).trim() && log.commenterUsername) {
          sentUsersOnMedia.add(String(log.commenterUsername).toLowerCase());
        }
      }
    }

    const ownerAccountId = String(cfg.instagramAccountId || '');
    const ownerUsername = String(cfg.instagramUsername || '').toLowerCase();
    const nowMs = Date.now();

    const summary = {
      total: comments.length,
      ready: 0,
      repliedByOwner: 0,
      alreadySent: 0,
      selfComments: 0,
      noMatch: 0,
      expired7d: 0,
    };
    const readyItems = [];
    const skippedSample = [];
    const seenReadyUsers = new Set();

    const pushSkipped = (comment, reason) => {
      if (skippedSample.length < 60) {
        skippedSample.push({
          commentId: comment.id,
          commenterUsername: comment.fromUsername || 'usuario',
          commentText: comment.text.slice(0, 240),
          reason,
        });
      }
    };

    for (const comment of comments) {
      const fromId = String(comment.fromId || '');
      const fromUser = String(comment.fromUsername || '').toLowerCase();

      if (
        (ownerAccountId && fromId === ownerAccountId) ||
        (ownerUsername && fromUser === ownerUsername)
      ) {
        summary.selfComments += 1;
        pushSkipped(comment, 'self_comment');
        continue;
      }

      const repliedByOwner = (comment.replies || []).some((reply) => {
        const rId = String(reply.fromId || '');
        const rUser = String(reply.fromUsername || '').toLowerCase();
        return (
          (ownerAccountId && rId === ownerAccountId) ||
          (ownerUsername && rUser === ownerUsername)
        );
      });

      if (repliedByOwner) {
        summary.repliedByOwner += 1;
        pushSkipped(comment, 'replied_by_owner');
        continue;
      }

      if (sentCommentIds.has(comment.id) || (skipDuplicateUsers && fromUser && sentUsersOnMedia.has(fromUser))) {
        summary.alreadySent += 1;
        pushSkipped(comment, 'already_sent');
        continue;
      }

      const commentTimeMs = comment.timestamp ? Date.parse(comment.timestamp) : NaN;
      if (!Number.isNaN(commentTimeMs) && nowMs - commentTimeMs > SEVEN_DAYS_MS) {
        summary.expired7d += 1;
        pushSkipped(comment, 'expired_7d');
        continue;
      }

      const candidateRules =
        automationId && automationId !== 'ALL'
          ? automations.map((r) => ({ ...r, active: true, mediaId: 'ALL' }))
          : automations;

      const match = selectMatchingRule(
        candidateRules,
        String(mediaId).trim(),
        undefined,
        comment.text
      );

      if (!match) {
        summary.noMatch += 1;
        pushSkipped(comment, 'no_match');
        continue;
      }

      if (skipDuplicateUsers && fromUser && seenReadyUsers.has(fromUser)) {
        summary.alreadySent += 1;
        pushSkipped(comment, 'already_sent');
        continue;
      }
      if (fromUser) seenReadyUsers.add(fromUser);

      const { rule, matchedKeyword } = match;
      summary.ready += 1;
      readyItems.push({
        commentId: comment.id,
        commenterUsername: comment.fromUsername || 'usuario',
        commentText: comment.text.slice(0, 300),
        timestamp: comment.timestamp || '',
        automationId: rule.id,
        automationName: rule.name,
        matchedKeyword,
        dmPreview: renderTemplate(rule.dmMessage, { username: comment.fromUsername }),
        publicReplyPreview: rule.publicReplyEnabled
          ? pickPublicReplyVariation(rule.publicReplyMessage, { username: comment.fromUsername })
          : '',
      });
    }

    return res.json({
      mediaId: String(mediaId).trim(),
      summary,
      readyItems,
      skippedSample,
    });
  } catch (err) {
    console.error('POST /api/backfill/scan error:', err);
    return res.status(400).json({
      error: err?.message || 'No se pudieron leer los comentarios de esta publicación.',
    });
  }
});

app.post('/api/backfill/send', requireAuth, async (req, res) => {
  const ownerId = req.user.uid;
  const { mediaId, items } = req.body || {};

  if (!mediaId || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'No hay comentarios seleccionados para enviar.' });
  }

  const batch = items.slice(0, 25);

  try {
    const cfgSnap = await db.collection('instagramConfigs').doc(ownerId).get();
    if (!cfgSnap.exists || !cfgSnap.data()?.accessToken || !cfgSnap.data()?.instagramAccountId) {
      return res.status(400).json({
        error: 'Primero conectá y probá la cuenta de Instagram en la pestaña Conexión Instagram.',
      });
    }
    const cfg = cfgSnap.data();

    const autoSnap = await db.collection('automations').where('ownerId', '==', ownerId).get();
    const rulesById = new Map(autoSnap.docs.map((d) => [d.id, { id: d.id, ...d.data() }]));

    let sent = 0;
    let failed = 0;
    let skipped = 0;
    let rateLimited = false;
    let rateLimitMessage = '';
    const results = [];

    for (let i = 0; i < batch.length; i += 1) {
      const item = batch[i];
      const commentId = String(item.commentId || '').trim();
      const rule = rulesById.get(String(item.automationId || ''));
      if (!commentId || !rule) {
        skipped += 1;
        continue;
      }

      const safeDocId = `${ownerId}_${commentId}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
      const logRef = db.collection('webhookLogs').doc(safeDocId);
      const nowIso = new Date().toISOString();

      try {
        await logRef.create({
          ownerId,
          commentId,
          automationId: rule.id,
          automationName: String(rule.name || 'Regla sin nombre').slice(0, 100),
          instagramAccountId: cfg.instagramAccountId,
          mediaId: String(mediaId).trim(),
          commenterUsername: String(item.commenterUsername || 'usuario').slice(0, 100),
          commentText: String(item.commentText || '').slice(0, 1000),
          matchedKeyword: String(item.matchedKeyword || '').slice(0, 60),
          dmStatus: 'PENDING',
          publicReplyStatus: rule.publicReplyEnabled ? 'PENDING' : 'SKIPPED',
          errorMessage: '',
          createdAt: nowIso,
        });
      } catch (dupErr) {
        if (dupErr?.code === 6 || String(dupErr?.message || '').includes('ALREADY_EXISTS')) {
          skipped += 1;
          results.push({
            commentId,
            commenterUsername: item.commenterUsername || 'usuario',
            dmStatus: 'SKIPPED',
            publicReplyStatus: 'SKIPPED',
            errorMessage: 'Ya procesado anteriormente',
          });
          continue;
        }
        throw dupErr;
      }

      let dmStatus = 'FAILED';
      let publicReplyStatus = rule.publicReplyEnabled ? 'FAILED' : 'SKIPPED';
      const errors = [];

      const dmText = renderTemplate(rule.dmMessage, {
        username: item.commenterUsername,
      });

      try {
        await sendPrivateReply({
          accessToken: cfg.accessToken,
          apiHost: cfg.apiHost || 'instagram',
          instagramAccountId: cfg.instagramAccountId,
          commentId,
          message: dmText,
          linkButtonTitle: rule.linkButtonTitle,
          linkButtonUrl: rule.linkButtonUrl,
        });
        dmStatus = 'SENT';
      } catch (dmErr) {
        const msg = dmErr?.message || 'Error al enviar DM';
        errors.push(`DM: ${msg}`);
        if (RATE_LIMIT_CODES.has(dmErr?.metaCode) || dmErr?.metaSubcode === 2534001) {
          rateLimited = true;
          rateLimitMessage =
            'Instagram limitó temporalmente los envíos para proteger la cuenta. Esperá 30 minutos y volvé a enviar la siguiente tanda.';
        }
      }

      if (!rateLimited && rule.publicReplyEnabled && rule.publicReplyMessage) {
        const publicText = pickPublicReplyVariation(rule.publicReplyMessage, {
          username: item.commenterUsername,
        });
        if (publicText) {
          try {
            await sendCommentReply({
              accessToken: cfg.accessToken,
              apiHost: cfg.apiHost || 'instagram',
              commentId,
              message: publicText,
            });
            publicReplyStatus = 'SENT';
          } catch (replyErr) {
            errors.push(`Comentario: ${replyErr?.message || 'Error al responder comentario'}`);
          }
        } else {
          publicReplyStatus = 'SKIPPED';
        }
      }

      await logRef.update({
        dmStatus,
        publicReplyStatus,
        errorMessage: errors.join(' | ').slice(0, 1000),
      });

      if (dmStatus === 'SENT') {
        sent += 1;
        await db
          .collection('automations')
          .doc(rule.id)
          .update({
            triggerCount: FieldValue.increment(1),
            updatedAt: new Date().toISOString(),
          })
          .catch(() => {});
      } else {
        failed += 1;
      }

      results.push({
        commentId,
        commenterUsername: item.commenterUsername || 'usuario',
        dmStatus,
        publicReplyStatus,
        errorMessage: errors.join(' | '),
      });

      if (rateLimited) break;
      if (i < batch.length - 1) {
        await sleep(1200);
      }
    }

    return res.json({
      sent,
      failed,
      skipped,
      rateLimited,
      rateLimitMessage,
      results,
    });
  } catch (err) {
    console.error('POST /api/backfill/send error:', err);
    return res.status(500).json({ error: 'No se pudo completar el envío por lote.' });
  }
});

// Serve built SPA
const distDir = path.join(__dirname, 'dist');
app.use(express.static(distDir));
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(distDir, 'index.html'));
});

const port = Number(process.env.PORT || 8080);
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
app.listen(port, host, () => {
  console.log(`INDUNOR Mensajes escuchando en http://localhost:${port}`);
});
