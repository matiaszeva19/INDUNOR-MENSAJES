export type MatchType = 'CONTAINS' | 'EXACT';

export interface Automation {
  id: string;
  ownerId: string;
  name: string;
  active: boolean;
  mediaId: string;
  mediaLabel?: string;
  keywords: string[];
  matchType: MatchType;
  dmMessage: string;
  linkButtonTitle?: string;
  linkButtonUrl?: string;
  publicReplyEnabled: boolean;
  publicReplyMessage?: string;
  triggerCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface InstagramConfigView {
  ownerId: string;
  apiHost: 'instagram' | 'facebook';
  instagramAccountId: string;
  instagramUsername: string;
  profilePictureUrl: string;
  hasAccessToken: boolean;
  accessTokenHint: string;
  hasAppSecret: boolean;
  appSecretHint: string;
  hasFacebookAppSecret: boolean;
  facebookAppSecretHint: string;
  webhookVerifyToken: string;
  connected: boolean;
  lastVerifiedAt: string;
  updatedAt: string;
}

export interface WebhookLog {
  id: string;
  ownerId: string;
  commentId: string;
  automationId: string;
  automationName: string;
  instagramAccountId: string;
  mediaId: string;
  commenterUsername: string;
  commentText: string;
  matchedKeyword: string;
  dmStatus: 'PENDING' | 'SENT' | 'FAILED' | 'SKIPPED';
  publicReplyStatus: 'PENDING' | 'SENT' | 'FAILED' | 'SKIPPED';
  errorMessage?: string;
  createdAt: string;
}

export interface InstagramMedia {
  id: string;
  caption: string;
  mediaType: string;
  mediaUrl: string;
  permalink: string;
  timestamp: string;
  commentsCount: number;
}

export interface SimulationResult {
  matched: boolean;
  automationId?: string;
  automationName?: string;
  matchedKeyword?: string;
  renderedDm?: string;
  linkButtonTitle?: string;
  linkButtonUrl?: string;
  publicReplyEnabled?: boolean;
  renderedPublicReply?: string;
}

export interface BackfillCommentCandidate {
  commentId: string;
  commenterUsername: string;
  commentText: string;
  timestamp: string;
  automationId: string;
  automationName: string;
  matchedKeyword: string;
  dmPreview: string;
  publicReplyPreview: string;
}

export interface BackfillSkippedItem {
  commentId: string;
  commenterUsername: string;
  commentText: string;
  reason: 'replied_by_owner' | 'already_sent' | 'self_comment' | 'no_match' | 'expired_7d';
}

export interface BackfillScanResult {
  mediaId: string;
  summary: {
    total: number;
    ready: number;
    repliedByOwner: number;
    alreadySent: number;
    selfComments: number;
    noMatch: number;
    expired7d: number;
  };
  readyItems: BackfillCommentCandidate[];
  skippedSample: BackfillSkippedItem[];
}

export interface BackfillSendResult {
  sent: number;
  failed: number;
  skipped: number;
  rateLimited: boolean;
  rateLimitMessage?: string;
  results: Array<{
    commentId: string;
    commenterUsername: string;
    dmStatus: string;
    publicReplyStatus: string;
    errorMessage?: string;
  }>;
}

