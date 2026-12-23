import { createHmac, timingSafeEqual } from 'node:crypto';

export const META_GRAPH_API_VERSION = process.env.META_GRAPH_API_VERSION || 'v25.0';

function graphBaseUrl(apiHost = 'instagram') {
  return apiHost === 'facebook'
    ? `https://graph.facebook.com/${META_GRAPH_API_VERSION}`
    : `https://graph.instagram.com/${META_GRAPH_API_VERSION}`;
}

export function normalizeText(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function matchKeyword(commentText, keywords = [], matchType = 'CONTAINS') {
  const normalizedComment = normalizeText(commentText);
  if (!normalizedComment) return null;

  for (const rawKeyword of keywords) {
    const keyword = normalizeText(rawKeyword);
    if (!keyword) continue;

    if (matchType === 'EXACT') {
      if (normalizedComment === keyword) return rawKeyword;
      const boundaryRegex = new RegExp(
        `(^|[^\\p{L}\\p{N}_])${escapeRegExp(keyword)}($|[^\\p{L}\\p{N}_])`,
        'u'
      );
      if (boundaryRegex.test(normalizedComment)) return rawKeyword;
    } else {
      if (normalizedComment.includes(keyword)) return rawKeyword;
    }
  }

  return null;
}

export function renderTemplate(template, { username } = {}) {
  const cleanUser = username ? `@${String(username).replace(/^@/, '')}` : '';
  return String(template || '')
    .replace(/\{username\}/gi, cleanUser || 'hola')
    .trim();
}

export function pickPublicReplyVariation(template, { username } = {}) {
  const variations = String(template || '')
    .split('|')
    .map((part) => part.trim())
    .filter(Boolean);
  if (variations.length === 0) return '';
  const chosen = variations[Math.floor(Math.random() * variations.length)];
  return renderTemplate(chosen, { username });
}

export function verifyWebhookSignature(rawBody, signatureHeader, secrets = []) {
  const validSecrets = secrets.map((s) => String(s || '').trim()).filter(Boolean);
  if (validSecrets.length === 0) return true;
  if (!signatureHeader || typeof signatureHeader !== 'string') return false;

  return validSecrets.some((secret) => {
    const expected =
      'sha256=' + createHmac('sha256', secret).update(rawBody).digest('hex');
    const actualBuf = Buffer.from(signatureHeader);
    const expectedBuf = Buffer.from(expected);
    if (actualBuf.length !== expectedBuf.length) return false;
    try {
      return timingSafeEqual(actualBuf, expectedBuf);
    } catch {
      return false;
    }
  });
}

export function parseCommentEvents(payload) {
  const events = [];
  if (!payload || payload.object !== 'instagram') return events;

  for (const entry of payload.entry || []) {
    for (const change of entry.changes || []) {
      if (change.field !== 'comments') continue;
      const value = change.value || {};
      const commentId = value.id || value.comment_id;
      const mediaId = value.media?.id || value.media_id;
      const originalMediaId =
        value.media?.original_media_id && value.media.original_media_id !== mediaId
          ? value.media.original_media_id
          : undefined;
      const commenterId = value.from?.id;

      if (!entry.id || !commentId || !mediaId || !commenterId) continue;
      if (String(commenterId) === String(entry.id)) continue;

      events.push({
        instagramAccountId: String(entry.id),
        commentId: String(commentId),
        commentText: String(value.text || ''),
        commenterId: String(commenterId),
        commenterUsername: value.from?.username ? String(value.from.username) : '',
        mediaId: String(mediaId),
        originalMediaId: originalMediaId ? String(originalMediaId) : undefined,
      });
    }
  }

  return events;
}

async function parseMetaResponse(response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data?.error) {
    const err = data?.error || {};
    const code = err.code ?? response.status;
    const subcode = err.error_subcode ? ` sub=${err.error_subcode}` : '';
    const message = err.message || `Error HTTP ${response.status} desde Meta Graph API`;
    const wrapped = new Error(`${message} [code=${code}${subcode}]`);
    wrapped.metaCode = code;
    wrapped.metaSubcode = err.error_subcode;
    throw wrapped;
  }
  return data;
}

export async function verifyMetaCredentials({ accessToken, preferredHost, manualAccountId }) {
  const hosts =
    preferredHost === 'facebook' ? ['facebook', 'instagram'] : ['instagram', 'facebook'];

  let lastError = null;
  for (const host of hosts) {
    try {
      const base = graphBaseUrl(host);
      if (host === 'instagram') {
        const url = new URL(`${base}/me`);
        url.searchParams.set('fields', 'id,user_id,username,name,profile_picture_url');
        const res = await fetch(url.toString(), {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        const profile = await parseMetaResponse(res);
        return {
          apiHost: 'instagram',
          instagramAccountId: String(manualAccountId || profile.user_id || profile.id),
          instagramUsername: String(profile.username || profile.name || ''),
          profilePictureUrl: String(profile.profile_picture_url || ''),
        };
      } else {
        if (manualAccountId) {
          const url = new URL(`${base}/${encodeURIComponent(manualAccountId)}`);
          url.searchParams.set('fields', 'id,username,name,profile_picture_url');
          const res = await fetch(url.toString(), {
            headers: { Authorization: `Bearer ${accessToken}` },
          });
          const profile = await parseMetaResponse(res);
          return {
            apiHost: 'facebook',
            instagramAccountId: String(profile.id || manualAccountId),
            instagramUsername: String(profile.username || profile.name || ''),
            profilePictureUrl: String(profile.profile_picture_url || ''),
          };
        }

        const pagesUrl = new URL(`${base}/me/accounts`);
        pagesUrl.searchParams.set(
          'fields',
          'id,name,instagram_business_account{id,username,profile_picture_url}'
        );
        const res = await fetch(pagesUrl.toString(), {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        const pages = await parseMetaResponse(res);
        const linked = (pages.data || []).find((p) => p.instagram_business_account?.id);
        if (linked?.instagram_business_account) {
          const ig = linked.instagram_business_account;
          return {
            apiHost: 'facebook',
            instagramAccountId: String(ig.id),
            instagramUsername: String(ig.username || linked.name || ''),
            profilePictureUrl: String(ig.profile_picture_url || ''),
          };
        }
        throw new Error(
          'No se encontró una cuenta de Instagram profesional vinculada a las Páginas de este token. Ingresá el ID de cuenta de Instagram manualmente.'
        );
      }
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError || new Error('No se pudo verificar el token con Meta Graph API.');
}

export async function listInstagramMedia({ accessToken, apiHost, instagramAccountId }) {
  const base = graphBaseUrl(apiHost);
  const path = apiHost === 'instagram' ? 'me/media' : `${encodeURIComponent(instagramAccountId)}/media`;
  const url = new URL(`${base}/${path}`);
  url.searchParams.set(
    'fields',
    'id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,comments_count'
  );
  url.searchParams.set('limit', '25');

  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const data = await parseMetaResponse(res);
  return (data.data || []).map((item) => ({
    id: String(item.id),
    caption: String(item.caption || ''),
    mediaType: String(item.media_type || 'IMAGE'),
    mediaUrl: String(item.thumbnail_url || item.media_url || ''),
    permalink: String(item.permalink || ''),
    timestamp: String(item.timestamp || ''),
    commentsCount: Number(item.comments_count || 0),
  }));
}

export async function getMediaCommentsWithReplies({
  accessToken,
  apiHost,
  mediaId,
  maxComments = 500,
}) {
  const base = graphBaseUrl(apiHost);
  const firstUrl = new URL(`${base}/${encodeURIComponent(mediaId)}/comments`);
  firstUrl.searchParams.set('fields', 'id,text,timestamp,from,replies{id,from}');
  firstUrl.searchParams.set('order', 'reverse_chronological');
  firstUrl.searchParams.set('limit', '50');
  firstUrl.searchParams.set('access_token', accessToken);

  const results = [];
  let nextUrl = firstUrl.toString();

  while (nextUrl && results.length < maxComments) {
    const res = await fetch(nextUrl);
    const page = await parseMetaResponse(res);
    const items = page.data || [];
    for (const c of items) {
      results.push({
        id: String(c.id),
        text: String(c.text || ''),
        timestamp: String(c.timestamp || ''),
        fromId: c.from?.id ? String(c.from.id) : '',
        fromUsername: c.from?.username ? String(c.from.username) : '',
        replies: (c.replies?.data || []).map((r) => ({
          id: r?.id ? String(r.id) : '',
          fromId: r?.from?.id ? String(r.from.id) : '',
          fromUsername: r?.from?.username ? String(r.from.username) : '',
        })),
      });
    }
    nextUrl = page.paging?.next || null;
  }

  return results.slice(0, maxComments);
}

export async function sendPrivateReply({
  accessToken,
  apiHost,
  instagramAccountId,
  commentId,
  message,
  linkButtonTitle,
  linkButtonUrl,
}) {
  const base = graphBaseUrl(apiHost);
  const endpoint = `${base}/${encodeURIComponent(instagramAccountId)}/messages`;

  const hasButton =
    Boolean(linkButtonTitle && String(linkButtonTitle).trim()) &&
    Boolean(linkButtonUrl && /^https?:\/\//i.test(String(linkButtonUrl).trim()));

  if (hasButton) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          recipient: { comment_id: commentId },
          message: {
            attachment: {
              type: 'template',
              payload: {
                template_type: 'button',
                text: String(message).slice(0, 640),
                buttons: [
                  {
                    type: 'web_url',
                    url: String(linkButtonUrl).trim(),
                    title: String(linkButtonTitle).trim().slice(0, 20),
                  },
                ],
              },
            },
          },
        }),
      });
      return await parseMetaResponse(res);
    } catch (templateErr) {
      if (templateErr?.metaCode !== 100 && templateErr?.metaCode !== 10) {
        throw templateErr;
      }
      // Fallback to plain text with link appended if Meta rejects button template
    }
  }

  const finalMessage = hasButton
    ? `${String(message).trim()}\n\n${String(linkButtonTitle).trim()}: ${String(linkButtonUrl).trim()}`
    : String(message).trim();

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      recipient: { comment_id: commentId },
      message: { text: finalMessage.slice(0, 1000) },
    }),
  });
  return parseMetaResponse(res);
}

export async function sendCommentReply({ accessToken, apiHost, commentId, message }) {
  const base = graphBaseUrl(apiHost);
  const res = await fetch(`${base}/${encodeURIComponent(commentId)}/replies`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ message: String(message).slice(0, 500) }),
  });
  return parseMetaResponse(res);
}
