export type GscSearchType =
  | 'web'
  | 'image'
  | 'video'
  | 'news'
  | 'discover'
  | 'googleNews'
  | 'webMultimodal'

export type GscSearchScope = 'overall' | 'generativeAi'

export type GscDimension = 'date' | 'query' | 'page' | 'country' | 'device'

export type GscAggregationType = 'auto' | 'byPage' | 'byProperty'

export type GscDataState = 'final' | 'all'

export type GscFilterOperator =
  | 'equals'
  | 'notEquals'
  | 'contains'
  | 'notContains'
  | 'includingRegex'
  | 'excludingRegex'

export interface GscFilter {
  dimension: GscDimension
  expression: string
  operator?: GscFilterOperator
}

export interface GscFilterGroup {
  groupType?: 'and'
  filters: GscFilter[]
}

export interface SearchAnalyticsParams {
  startDate: string
  endDate: string
  dimensions?: GscDimension[]
  type?: GscSearchType
  /** 'generativeAi' is only supported when type is 'web', 'webMultimodal', or 'discover'. */
  scope?: GscSearchScope
  dimensionFilterGroups?: GscFilterGroup[]
  aggregationType?: GscAggregationType
  rowLimit?: number
  startRow?: number
  dataState?: GscDataState
}

export interface GscRow {
  keys: string[]
  clicks: number
  impressions: number
  ctr: number
  /** Not returned when type is 'discover' or 'googleNews', or when scope is 'generativeAi'. */
  position?: number
}

export interface SearchAnalyticsResponse {
  rows?: GscRow[]
  responseAggregationType?: string
}

export type GscPermissionLevel =
  | 'siteOwner'
  | 'siteFullUser'
  | 'siteRestrictedUser'
  | 'siteUnverifiedUser'

export type GscPlatform = 'youtube' | 'instagram' | 'tiktok' | 'x'

export interface GscPlatformProperty {
  platform: GscPlatform
  handle?: string
}

export interface GscSite {
  siteUrl: string
  permissionLevel: GscPermissionLevel
  /** Present only for platform properties (siteUrl starts with "sc-creator-profile:"). */
  platformProperty?: GscPlatformProperty
}

export type GscIndexVerdict =
  | 'VERDICT_UNSPECIFIED'
  | 'PASS'
  | 'PARTIAL'
  | 'FAIL'
  | 'NEUTRAL'

export type GscRobotsTxtState =
  | 'ROBOTS_TXT_STATE_UNSPECIFIED'
  | 'ALLOWED'
  | 'DISALLOWED'

export type GscIndexingState =
  | 'INDEXING_STATE_UNSPECIFIED'
  | 'INDEXING_ALLOWED'
  | 'BLOCKED_BY_META_TAG'
  | 'BLOCKED_BY_HTTP_HEADER'
  | 'BLOCKED_BY_ROBOTS_TXT'

export type GscPageFetchState =
  | 'PAGE_FETCH_STATE_UNSPECIFIED'
  | 'SUCCESSFUL'
  | 'SOFT_404'
  | 'BLOCKED_ROBOTS_TXT'
  | 'NOT_FOUND'
  | 'ACCESS_DENIED'
  | 'SERVER_ERROR'
  | 'REDIRECT_ERROR'
  | 'ACCESS_FORBIDDEN'
  | 'BLOCKED_4XX'
  | 'INTERNAL_CRAWL_ERROR'
  | 'INVALID_URL'

export type GscCrawledAs =
  | 'CRAWLING_USER_AGENT_UNSPECIFIED'
  | 'DESKTOP'
  | 'MOBILE'

export interface GscInspectUrlParams {
  inspectionUrl: string
  siteUrl?: string
  languageCode?: string
}

export interface GscIndexStatusResult {
  verdict: GscIndexVerdict
  /** Localized human-readable coverage state, e.g. "Crawled - currently not indexed". */
  coverageState?: string
  robotsTxtState: GscRobotsTxtState
  indexingState: GscIndexingState
  pageFetchState: GscPageFetchState
  crawledAs?: GscCrawledAs
  lastCrawlTime?: string
  googleCanonical?: string
  userCanonical?: string
  referringUrls: string[]
  sitemap: string[]
}

/**
 * Normalized URL Inspection result. Only `indexStatusResult` is normalized;
 * `raw` keeps the full `inspectionResult` payload (AMP, rich results, mobile usability).
 */
export interface GscUrlInspectionResult {
  inspectionResultLink?: string
  indexStatusResult: GscIndexStatusResult
  /** Full `inspectionResult` object returned by Google, including `ampResult` / `richResultsResult` when present. */
  raw: Record<string, unknown>
}

export const GSC_MAX_ROW_LIMIT = 25_000
