import type { CurrentUserLike } from "./user";
import type { MarkerConfig } from "./script";
import type { PersonaLike, OrgData, TagLike } from "./persona";
import type { CoverDesign } from "./coverDesign";

export type { PersonaLike, OrgData, TagLike };

export interface ApiListResponse<T> {
  items: T[];
  total?: number;
  limit?: number;
  offset?: number;
  [key: string]: unknown;
}

export interface ScriptOwnerLike {
  id?: string;
  name?: string;
  displayName?: string;
  avatar?: string;
  avatarUrl?: string;
}

export interface ScriptSeriesLike {
  id?: string;
  name?: string;
  summary?: string;
  coverUrl?: string;
  coverCrop?: { cx?: number; cy?: number; zoom?: number } | null;
}

export interface BaseScriptApi {
  id: string;
  title: string;
  content?: string;
  folder?: string;
  ownerId?: string;
  lastModified?: number;
  updatedAt?: number | string;
  draftDate?: string;
  status?: string;
  type?: string;
  coverUrl?: string | null;
  coverCrop?: { cx?: number; cy?: number; zoom?: number } | null;
  coverDesign?: CoverDesign | null;
  hasPublishIdentity?: boolean;
  metadataSeriesName?: string;
  publishReadiness?: "needs_work" | "ready" | "published";
  markerThemeId?: string;
  markerTheme?: { configs?: MarkerConfig[] };
  customMetadata?: Array<{ key?: string; value?: string; type?: string }>;
  tags?: Array<{ id?: string; name: string }>;
  targetAudience?: string | null;
  contentRating?: string | null;
  license?: string | null;
  licenseSpecialTerms?: string | null;
  authorDisplayMode?: string | null;
  authorOverrideName?: string | null;
  views?: number;
  likes?: number;
  seriesId?: string | null;
  seriesOrder?: number | null;
  series?: ScriptSeriesLike;
  synopsis?: string | null;
  outline?: string | null;
  activityName?: string | null;
  activityBannerUrl?: string | null;
  activityContent?: string | null;
  activityWorkUrl?: string | null;
  activityDemoLinks?: string | null;  // JSON string
  organizationId?: string | null;
  organization?: OrgData;
  personaId?: string | null;
  persona?: Partial<PersonaLike>;
  owner?: ScriptOwnerLike;
  author?: string | ScriptOwnerLike;
  [key: string]: unknown;
}

export interface StudioScriptCounts {
  all: number;
  needs_work: number;
  ready: number;
  published: number;
}

export interface StudioScriptsResponse {
  items: BaseScriptApi[];
  total: number;
  limit: number;
  offset: number;
  nextOffset?: number | null;
  counts: StudioScriptCounts;
}

export interface StudioBootstrapResponse {
  scripts: StudioScriptsResponse;
  personas: PersonaLike[];
  organizations: OrgData[];
  tags: TagLike[];
  series: SeriesLike[];
  myInvites: OrganizationInvite[];
}

export interface ScriptCreatePayload {
  title: string;
  type?: string;
  folder?: string;
}

export interface ScriptCreateResponse {
  id: string;
}

export type ScriptUpdatePayload = Partial<BaseScriptApi>;

export interface ScriptReorderItem {
  id: string;
  order?: number;
  sortOrder?: number;
  folder?: string;
}

export interface ScriptMutationResponse {
  ok?: boolean;
  success?: boolean;
  newOwnerId?: string;
}

export interface OrganizationMember {
  id: string;
  uid?: string;
  userId?: string;
  displayName?: string;
  email?: string;
  role?: string;
}

export interface OrganizationInvite {
  id: string;
  orgId?: string;
  userId?: string;
  displayName?: string;
  email?: string;
  role?: string;
}

export interface OrganizationRequest {
  id: string;
  orgId?: string;
  userId?: string;
  displayName?: string;
  email?: string;
  message?: string;
}

export interface OrganizationMembersResponse {
  users: OrganizationMember[];
  personas: Array<Record<string, unknown>>;
}

export interface OrganizationInvitesResponse {
  invites: OrganizationInvite[];
}

export interface OrganizationRequestsResponse {
  requests: OrganizationRequest[];
}

export type OrganizationPayload = Partial<OrgData> & {
  name?: string;
  description?: string;
};

export type PersonaPayload = Partial<PersonaLike> & {
  displayName?: string;
};

export interface SeriesLike {
  id: string;
  name?: string;
  description?: string;
  summary?: string;
  coverUrl?: string;
  coverCrop?: { cx?: number; cy?: number; zoom?: number } | null;
  slug?: string;
  scriptCount?: number;
  updatedAt?: number;
}

export interface SeriesPayload {
  name?: string;
  description?: string;
  summary?: string;
  coverUrl?: string;
  coverCrop?: { cx?: number; cy?: number; zoom?: number } | null;
}

export interface SeriesReorderItem {
  scriptId: string;
  seriesOrder: number | null;
}

export interface PublicTermsConfig {
  required?: boolean;
  version?: string;
  title?: string;
  intro?: string;
  content?: string;
  sections?: Array<{
    id?: string;
    title?: string;
    body?: string;
  }>;
  requiredChecks?: Array<{
    id: string;
    label?: string;
  }>;
  updatedAt?: string | number;
  [key: string]: unknown;
}

export interface AdApplication {
  placement: "homepage" | "demos" | "audio-works";
  title: string;
  link: string;
  imageUrl: string;
  startDate?: string | null;
  endDate?: string | null;
}

export interface HomepageBannerItem {
  placement?: AdApplication["placement"] | null;
  startDate?: string | null;
  endDate?: string | null;
  id: string;
  eyebrow?: string;
  title?: string;
  content?: string;
  link?: string;
  imageUrl?: string;
  imageAlt?: string;
  imageCrop?: { cx?: number; cy?: number; zoom?: number } | null;
  imageMobileCrop?: { cx?: number; cy?: number; zoom?: number } | null;
  imageDesktopCrop?: { cx?: number; cy?: number; zoom?: number } | null;
  imageUltraWideCrop?: { cx?: number; cy?: number; zoom?: number } | null;
  imageBackgroundMode?: "cover" | "blur-fill";
}

export interface HomepageBanner {
  title?: string;
  content?: string;
  link?: string;
  imageUrl?: string;
  items?: HomepageBannerItem[];
}

export interface DemoBanner {
  items?: HomepageBannerItem[];
}

export interface PublicBundleResponse {
  scripts?: BaseScriptApi[];
  personas?: PersonaLike[];
  organizations?: OrgData[];
  themes?: Array<Record<string, unknown>>;
  termsConfig?: PublicTermsConfig | null;
  banner?: HomepageBanner | null;
  externalPublicScripts?: ExternalPublicScript[];
  demoSubmissions?: PublicDemoEntry[];
  activityPages?: ActivityPage[];
  [key: string]: unknown;
}

export interface ActivityPage {
  id: string;
  slug: string;
  title: string;
  summary: string;
  coverUrl: string;
  coverCrop?: { cx?: number; cy?: number; zoom?: number } | null;
  body: string;
  scriptIds: string[];
  externalScriptIds: string[];
  acceptingSubmissions: boolean;
  status: "draft" | "published";
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
  publishedAt?: number | null;
}

export interface ActivitySubmissionRecord {
  id: string;
  activityPageId: string;
  kind: "demo" | "script";
  title: string;
  summary: string;
  link: string;
  coverUrl: string;
  scriptType?: "internal" | "external" | null;
  scriptId?: string | null;
  externalScriptId?: string | null;
  voiceTypes: Array<"male" | "female">;
  createdAt: number;
}

export interface AdminVoiceActor extends PersonaLike {
  ownerId?: string | null;
  ownerName: string;
  voiceActorHidden: boolean;
  sourceTypes: string[];
  demoCount: number;
  internalDemoCount: number;
  externalDemoCount: number;
  scriptCount: number;
}

export interface PublicDemoEntry {
  id: string;
  scriptType: "internal" | "external";
  scriptId?: string | null;
  externalScriptId?: string | null;
  scriptTitle: string;
  scriptUrl: string;
  demoName?: string;
  demoUrl: string;
  coverUrl?: string;
  cast?: string;
  voiceTypes?: Array<"male" | "female">;
  voiceActorIds?: string[];
  manualVoiceActors?: Array<{ name: string; socialUrl?: string; personaId?: string }>;
  description?: string;
  displayName?: string;
  createdAt: number;
}

export interface ExternalPublicScript {
  id: string;
  sourceUrl: string;
  canonicalUrl?: string;
  sourceDomain?: string;
  sourceName?: string;
  authorName?: string;
  authorPersonaId?: string | null;
  authorBio?: string;
  authorUrl?: string;
  authorAvatarUrl?: string;
  organizationName?: string;
  organizationBio?: string;
  organizationUrl?: string;
  organizationAvatarUrl?: string;
  remoteTitle?: string;
  remoteSummary?: string;
  remoteCoverUrl?: string;
  titleOverride?: string;
  summaryOverride?: string;
  coverUrlOverride?: string;
  seriesName?: string;
  seriesOrder?: number | null;
  demoLinks?: Array<{ id?: string; name?: string; url: string; coverUrl?: string; cast?: string; voiceTypes?: Array<"male" | "female">; voiceActorIds?: string[]; description?: string }>;
  title: string;
  summary?: string;
  coverUrl?: string;
  categories?: string[];
  status?: "draft" | "published" | "hidden";
  sortOrder?: number;
  lastFetchedAt?: number | null;
  lastFetchError?: string;
  sourceCreatedAt?: number | null;
  sourceModifiedAt?: number | null;
  createdAt?: number;
  mountedAt?: number;
  updatedAt?: number;
}

export interface ExternalAuthorPageProfile {
  authorKey: string;
  linkedPersonaId?: string | null;
  displayName: string;
  bio: string;
  profileUrl: string;
  avatarUrl: string;
  isHidden: boolean;
  createdAt?: number;
  updatedAt?: number;
}

export interface TagApi {
  id: string;
  name: string;
  color?: string;
}

export interface PublicTermsAcceptancePayload {
  termsVersion?: string;
  scriptId?: string;
  version?: string;
  acceptedAt?: string | number;
  visitorId?: string;
  locale?: string;
  timezone?: string;
  timezoneOffsetMinutes?: number;
  userAgent?: string;
  platform?: string;
  screen?: {
    width?: number;
    height?: number;
    colorDepth?: number;
    pixelRatio?: number;
  };
  viewport?: {
    width?: number;
    height?: number;
  };
  pagePath?: string;
  referrer?: string;
  acceptedChecks?: string[];
}

export interface SearchUser {
  id: string;
  uid?: string;
  displayName?: string;
  email?: string;
  photoURL?: string;
}

export interface AdminPaginationQuery {
  q?: string;
  limit?: number;
  offset?: number;
}

export interface PublicTermsAcceptancesQuery extends AdminPaginationQuery {}

export interface PublicTermsAcceptanceRecord {
  id: string;
  userId?: string;
  scriptId?: string;
  version?: string;
  acceptedAt?: string | number;
}

export interface PublicFeedbackRecord {
  id: string;
  kind: "bug" | "listing" | "ad_application" | "demo_submission";
  contactName: string;
  contactEmail: string;
  scriptTitle: string;
  scriptSummary: string;
  authorName: string;
  authorBio: string;
  authorSocialUrl: string;
  documentUrl: string;
  coverUrl: string;
  categories: string[];
  seriesName: string;
  notes: string;
  content: string;
  pageUrl: string;
  activityPageId?: string | null;
  status: "new" | "reviewed" | "closed";
  createdAt: number;
  updatedAt: number;
}

export interface PublicFeedbackCreate {
  adApplication?: AdApplication;
  kind: "bug" | "listing" | "ad_application" | "demo_submission";
  contactName?: string;
  contactEmail?: string;
  scriptTitle?: string;
  scriptSummary?: string;
  authorName?: string;
  authorBio?: string;
  authorSocialUrl?: string;
  documentUrl?: string;
  coverUrl?: string;
  categories?: string[];
  seriesName?: string;
  notes?: string;
  content?: string;
  pageUrl?: string;
  activityPageId?: string;
  website?: string;
}

export interface PublicDemoSubmissionRecord {
  id: string;
  ownerId?: string | null;
  voiceActorPersonaId?: string | null;
  scriptType: "internal" | "external";
  scriptId?: string | null;
  externalScriptId?: string | null;
  activityPageId?: string | null;
  scriptTitle: string;
  scriptUrl: string;
  demoName: string;
  demoUrl: string;
  coverUrl: string;
  cast: string;
  voiceTypes: Array<"male" | "female">;
  voiceActorIds: string[];
  manualVoiceActors: Array<{ name: string; socialUrl: string; personaId?: string | null }>;
  voiceActorNames: string[];
  description: string;
  displayName: string;
  contactEmail: string;
  status: "pending" | "approved" | "rejected";
  reviewedAt?: number | null;
  createdAt: number;
}

export interface StudioDemoSubmissionPayload {
  scriptType: "internal" | "external";
  scriptId?: string;
  externalScriptId?: string;
  voiceActorPersonaId: string;
  demoName?: string;
  demoUrl: string;
  coverUrl?: string;
  cast?: string;
  voiceTypes?: Array<"male" | "female">;
  description?: string;
}

export interface StudioDemoSubmissionUpdatePayload {
  demoName?: string;
  demoUrl: string;
  coverUrl?: string;
  cast?: string;
  voiceTypes?: Array<"male" | "female">;
  description?: string;
}

export interface PublicDemoSubmissionListResponse {
  total: number;
  items: PublicDemoSubmissionRecord[];
}

export interface PublicAudioWorkSubmissionRecord {
  purchaseUrls?: string[];
  participants?: import("@write/public-ui/WorkParticipantEditor").WorkParticipantInput[];
  unresolvedParticipantCount?: number;
  otherSourceCredits?: Array<{ sourceRole: string; creditedAs: string; sourceUrl: string }>;
  id: string;
  title: string;
  url: string;
  coverUrl: string;
  description: string;
  creatorName: string;
  creatorUrl: string;
  organizationId?: string | null;
  voiceActorIds?: string[];
  accessType?: "paid" | "free";
  contactEmail: string;
  status: "pending" | "approved" | "rejected";
  reviewedAt?: number | null;
  createdAt: number;
}

export interface PublicAudioWorkSubmissionListResponse {
  total: number;
  items: PublicAudioWorkSubmissionRecord[];
}

export interface VoiceActorProfileSubmission {
  id: string;
  personaId: string;
  profileKind?: "voice_actor" | "author" | "production";
  personaName: string;
  submitterName: string;
  contactEmail: string;
  contributorName?: string;
  collaborators?: Array<{ name?: string; contributedAt?: number }>;
  currentProfile?: {
    displayName?: string;
    bio?: string;
    avatar?: string;
    website?: string;
    links?: Array<{ label?: string; url?: string }>;
    organizations?: Array<{ name?: string; url?: string }>;
    works?: Array<{ title?: string; role?: string; url?: string; coverUrl?: string; description?: string; creditRole?: string; workType?: string; characterName?: string }>;
  };
  acceptedFields?: string[];
  profile: {
    displayName?: string;
    contributorName?: string;
    bio?: string;
    avatar?: string;
    website?: string;
    links?: Array<{ label?: string; url?: string }>;
    organizations?: Array<{ name?: string; url?: string }>;
    works?: Array<{ title?: string; role?: string; url?: string; coverUrl?: string; description?: string; creditRole?: string; workType?: string; characterName?: string }>;
  };
  status: "pending" | "approved" | "rejected";
  reviewNote?: string;
  reviewedAt?: number | null;
  createdAt: number;
}

export interface VoiceActorProfileSubmissionListResponse {
  total: number;
  items: VoiceActorProfileSubmission[];
}

export interface ProductionResourceSubmission {
  id: string;
  submitterName: string;
  contactEmail: string;
  profile: {
    name: string;
    category: "voice_actor" | "post_production" | "cover_art" | "recording_studio";
    recordingEntityType?: "person" | "studio" | null;
    bio: string;
    avatarUrl: string;
    profileUrl: string;
    links: Array<{ label: string; url: string }>;
    works: Array<{ title: string; url: string; role: string; workType?: "audio" | "game" | "video" | "other"; coverUrl?: string }>;
  };
  status: "pending" | "approved" | "rejected";
  reviewNote: string;
  publishedId?: string | null;
  reviewedAt?: number | null;
  createdAt: number;
}

export interface ProductionResourceSubmissionListResponse {
  total: number;
  items: ProductionResourceSubmission[];
}

export interface ExternalAuthorProfileSubmission {
  id: string;
  authorKey: string;
  authorName: string;
  submitterName: string;
  contactEmail: string;
  contributorName?: string;
  collaborators?: Array<{ name?: string; contributedAt?: number }>;
  currentProfile?: Record<string, unknown>;
  profile: Record<string, unknown>;
  acceptedFields?: string[];
  status: "pending" | "approved" | "rejected";
  reviewNote?: string;
  reviewedAt?: number | null;
  createdAt: number;
}

export interface ExternalAuthorProfileSubmissionListResponse {
  total: number;
  items: ExternalAuthorProfileSubmission[];
}

export interface AdminDemoRecord {
  id: string;
  sourceKind: "submission" | "internal" | "external";
  parentId?: string | null;
  scriptTitle: string;
  scriptUrl: string;
  demoName: string;
  demoUrl: string;
  coverUrl: string;
  cast: string;
  voiceTypes: Array<"male" | "female">;
  voiceActorIds: string[];
  voiceActorNames?: string[];
  description: string;
  displayName: string;
  contactEmail: string;
  status: "pending" | "approved" | "rejected";
  createdAt: number;
}

export interface AdminDemoTarget {
  id: string;
  sourceKind: "internal" | "external";
  title: string;
  authorName: string;
}

export interface AdminDemoMutationPayload {
  sourceKind: "submission" | "internal" | "external";
  parentId?: string;
  scriptTitle?: string;
  scriptUrl?: string;
  demoName: string;
  demoUrl: string;
  coverUrl?: string;
  cast?: string;
  voiceTypes?: Array<"male" | "female">;
  voiceActorIds?: string[];
  description?: string;
  displayName?: string;
  contactEmail?: string;
  status?: "pending" | "approved" | "rejected";
}

export interface PublicFeedbackResponse {
  success: boolean;
  feedbackId: string;
  createdAt: number;
}

export interface PublicFeedbackListResponse {
  total: number;
  items: PublicFeedbackRecord[];
}

export interface ScriptMetadataUpdatePayload {
  title?: string;
  author?: string;
  draftDate?: string;
  status?: string;
  markerThemeId?: string | null;
  coverUrl?: string | null;
  coverCrop?: { cx?: number; cy?: number; zoom?: number } | null;
  organizationId?: string | null;
  personaId?: string | null;
  disableCopy?: boolean;
  seriesId?: string | null;
  seriesOrder?: number | null;
  licenseCommercial?: string;
  licenseDerivative?: string;
  licenseNotify?: string;
  targetAudience?: string | null;
  contentRating?: string | null;
  license?: string | null;
  licenseSpecialTerms?: string | null;
  authorDisplayMode?: string | null;
  authorOverrideName?: string | null;
  customMetadata?: Array<Record<string, unknown>>;
  tags?: Array<string | TagLike>;
}

export interface UserSettingsResponse {
  settings?: Record<string, unknown>;
  displayName?: string | null;
  avatar?: string | null;
  handle?: string | null;
}

export interface MarkerThemeApi {
  id: string;
  name: string;
  configs: MarkerConfig[];
  layoutConfig?: import('../lib/v2').LayoutConfig;
  isPublic?: boolean;
  description?: string;
}

export interface SaveUserSettingsPayload {
  settings: Record<string, unknown>;
  displayName?: string | null;
  avatar?: string | null;
  handle?: string | null;
}

export type AuthUser = CurrentUserLike | null | undefined;
