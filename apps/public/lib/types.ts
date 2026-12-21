export interface ScriptOwner {
  id?: string;
  displayName?: string;
  avatar?: string;
  avatarUrl?: string;
}

export interface ScriptSeries {
  id?: string;
  name?: string;
  summary?: string;
  coverUrl?: string;
}

export interface ScriptPersona {
  id?: string;
  displayName?: string;
  avatar?: string;
  bio?: string;
  website?: string;
  defaultLicenseCommercial?: string;
  defaultLicenseDerivative?: string;
  defaultLicenseNotify?: string;
}

export interface ScriptOrg {
  id?: string;
  name?: string;
  logoUrl?: string;
  description?: string;
}

export interface PublicScript {
  id: string;
  hasDemo?: boolean;
  title: string;
  content?: string;
  synopsis?: string | null;
  coverUrl?: string | null;
  coverCrop?: { cx?: number | null; cy?: number | null; zoom?: number | null } | null;
  coverDesign?: import("@write/public-ui").CoverDesign | null;
  tags?: Array<{ id?: string; name: string }>;
  views?: number;
  likes?: number;
  contentLength?: number;
  /** Original creation/publication timestamp. Do not replace with lastModified. */
  createdAt?: number;
  /** Original date entered with imported script metadata, when available. */
  draftDate?: string;
  lastModified?: number;
  updatedAt?: number | string;
  seriesId?: string | null;
  seriesOrder?: number | null;
  series?: ScriptSeries | null;
  owner?: ScriptOwner;
  persona?: ScriptPersona | null;
  organization?: ScriptOrg | null;
  customMetadata?: Array<{ key?: string; value?: string; [k: string]: unknown }>;
  targetAudience?: string | null;
  contentRating?: string | null;
  license?: string | null;
  licenseSpecialTerms?: string | null;
  authorDisplayMode?: string | null;
  authorOverrideName?: string | null;
  licenseCommercial?: string | null;
  licenseDerivative?: string | null;
  licenseNotify?: string | null;
  outline?: string | null;
  activityName?: string | null;
  activityBannerUrl?: string | null;
  activityContent?: string | null;
  activityWorkUrl?: string | null;
  activityDemoLinks?: string | null;
  disableCopy?: boolean;
  isPublic?: number | boolean;
  [key: string]: unknown;
}

export interface ExternalPublicScript {
  id: string;
  hasDemo?: boolean;
  sourceUrl: string;
  canonicalUrl?: string;
  sourceDomain?: string;
  sourceName?: string;
  externalAuthorId?: string | null;
  authorKey?: string;
  authorName?: string;
  authorBio?: string;
  authorUrl?: string;
  authorAvatarUrl?: string;
  authorProfileKey?: string;
  authorPersonaId?: string | null;
  authorSupplement?: {
    website?: string;
    links?: Array<{ label?: string; url?: string }>;
    organizations?: Array<{ name?: string; url?: string; description?: string }>;
    works?: Array<{ title?: string; role?: string; url?: string; coverUrl?: string; description?: string }>;
  };
  authorContributors?: Array<{ name?: string; contributedAt?: number }>;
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
  demoLinks?: Array<{
    id?: string;
    name?: string;
    url: string;
    coverUrl?: string;
    cast?: string;
    description?: string;
    voiceTypes?: Array<"male" | "female">;
    voiceActorIds?: string[];
    manualVoiceActors?: Array<{ name: string; socialUrl?: string; personaId?: string }>;
  }>;
  title: string;
  summary?: string;
  coverUrl?: string;
  categories?: string[];
  views?: number;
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
  publishedAt?: number | null;
}

export interface PublicDemoSubmission {
  id: string;
  scriptType: "internal" | "external";
  scriptId?: string | null;
  externalScriptId?: string | null;
  scriptTitle: string;
  scriptUrl: string;
  demoName?: string;
  demoUrl: string;
  coverUrl?: string;
  scriptCoverUrl?: string;
  cast?: string;
  voiceTypes?: Array<"male" | "female">;
  voiceActorIds?: string[];
  voiceActorPersonaId?: string | null;
  manualVoiceActors?: Array<{ name: string; socialUrl?: string; personaId?: string }>;
  description?: string;
  scriptSummary?: string;
  scriptAuthorName?: string;
  scriptAuthorHref?: string;
  scriptAuthorAvatarUrl?: string;
  organizationName?: string;
  organizationHref?: string;
  displayName?: string;
  createdAt: number;
}

export interface PublicAudioWork {
  purchaseUrls?: string[];
  mergedFromIds?: string[];
  id: string;
  title: string;
  url: string;
  coverUrl?: string;
  description?: string;
  creatorName?: string;
  creatorUrl?: string;
  organizationId?: string | null;
  voiceActors?: Array<{ id: string; name: string; avatar?: string }>;
  credits?: Array<{ role: string; sourceRole: string; creditedAs: string; provenance: "official_page" | "catalog_description"; sourceUrl: string; personaId?: string; personaAvatar?: string }>;
  accessType?: "paid" | "free";
  publishedAt?: number | null;
  createdAt?: number;
}

export interface PublicOrg {
  id: string;
  name: string;
  description?: string;
  website?: string;
  logoUrl?: string;
  bannerUrl?: string;
  bannerCrop?: { cx?: number | null; cy?: number | null; zoom?: number | null } | null;
  tags?: string[];
  members?: PublicPersona[];
  /** Synthetic route used for organizations imported from external scripts. */
  externalHref?: string;
}

export type ProductionRole = "post_production" | "cover_art" | "recording_studio";
export type PublicIdentityRole = "scriptwriter" | "voice_actor" | ProductionRole;
export const PRODUCTION_ROLES: readonly ProductionRole[] = ["post_production", "cover_art", "recording_studio"];

export interface PublicProductionCredit {
  id: string;
  audioWorkId?: string | null;
  title: string;
  url: string;
  coverUrl: string;
  creditRole: ProductionRole;
  creditedAs: string;
  workType?: "audio" | "game" | "video" | "other";
}

export interface PublicWorkParticipation extends Omit<PublicProductionCredit, "creditRole"> {
  characterName?: string;
  description?: string;
  creditRole: PublicIdentityRole;
  publishedAt?: number | null;
}

export interface PublicPersona {
  id: string;
  ownerId?: string;
  displayName: string;
  bio?: string;
  avatar?: string;
  bannerUrl?: string;
  website?: string;
  links?: Array<{ url?: string; label?: string }> | string;
  tags?: string[];
  roles?: PublicIdentityRole[];
  profileSources?: string[];
  roleProfiles?: Partial<Record<PublicIdentityRole, Record<string, unknown>>>;
  /** Post-production, cover art and recording credits, newest first. */
  productionCredits?: PublicProductionCredit[];
  workParticipations?: PublicWorkParticipation[];
  /** Everyone whose reviewed edits shaped this profile, oldest first. */
  profileContributors?: Array<{ name?: string; contributedAt?: number }>;
  voiceActorCollaborationEnabled?: boolean;
  voiceActorClaimed?: boolean;
  voiceActorHidden?: boolean;
  organizationIds?: string[];
  organizations?: PublicOrg[];
  voiceActorWorks?: Array<{ title?: string; role?: string; url?: string; coverUrl?: string; description?: string }>;
  voiceActorOrganizations?: Array<{ name?: string; url?: string; description?: string }>;
  voiceActorContributors?: Array<{ name?: string; contributedAt?: number }>;
  /** Synthetic route used for authors imported from external scripts. */
  externalHref?: string;
}
