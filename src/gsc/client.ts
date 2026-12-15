import {
  GOOGLE_READONLY_SCOPES,
  getSharedGoogleAuth,
  type GoogleTokenProvider,
} from '../auth/google.js'
import {
  AnalyticsKitConfigError,
  createConfigGetter,
  createTimeoutSignal,
  requireConfig,
  requireIntParam,
  validateTimeoutMs,
} from '../config.js'
import { AnalyticsKitError, throwApiError, wrapRequestError } from '../errors.js'
import {
  GSC_MAX_ROW_LIMIT,
  type GscCrawledAs,
  type GscIndexStatusResult,
  type GscIndexingState,
  type GscIndexVerdict,
  type GscInspectUrlParams,
  type GscPageFetchState,
  type GscRobotsTxtState,
  type GscSite,
  type GscUrlInspectionResult,
  type SearchAnalyticsParams,
  type SearchAnalyticsResponse,
} from './types.js'

const API_BASE = 'https://www.googleapis.com/webmasters/v3/sites'
const INSPECTION_API_URL = 'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect'

export type { GoogleTokenProvider }

export interface CreateGscClientOptions {
  siteUrl?: string
  clientEmail?: string
  privateKey?: string
  env?: Record<string, string | undefined>
  auth?: GoogleTokenProvider
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

export interface GscClient {
  readonly siteUrl: string
  searchAnalytics(params: SearchAnalyticsParams): Promise<SearchAnalyticsResponse>
  searchAnalyticsAll(
    params: SearchAnalyticsParams,
    options?: { maxRows?: number },
  ): Promise<SearchAnalyticsResponse['rows']>
  listSites(): Promise<GscSite[]>
  getSite(siteUrl?: string): Promise<GscSite>
  inspectUrl(params: GscInspectUrlParams): Promise<GscUrlInspectionResult>
  inspectUrls(
    urls: readonly string[],
    options?: Omit<GscInspectUrlParams, 'inspectionUrl'>,
  ): Promise<GscUrlInspectionResult[]>
}

export function createGscClient(options: CreateGscClientOptions = {}): GscClient {
  const getter = createConfigGetter(options.env, {
    GSC_SITE_URL: options.siteUrl,
    GOOGLE_SERVICE_ACCOUNT_EMAIL: options.clientEmail,
    GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: options.privateKey,
  })
  const siteUrl = validateSiteUrl(requireConfig(getter, 'GSC_SITE_URL'))
  const auth =
    options.auth ??
    getSharedGoogleAuth(
      {
        clientEmail: requireConfig(getter, 'GOOGLE_SERVICE_ACCOUNT_EMAIL'),
        privateKey: requireConfig(getter, 'GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY'),
      },
      GOOGLE_READONLY_SCOPES,
      { fetchImpl: options.fetchImpl, timeoutMs: options.timeoutMs },
    )
  const fetchImpl = options.fetchImpl ?? fetch
  validateTimeoutMs(options.timeoutMs)

  async function searchAnalytics(
    params: SearchAnalyticsParams,
  ): Promise<SearchAnalyticsResponse> {
    if (!params.startDate || !params.endDate) {
      throw new AnalyticsKitConfigError('startDate and endDate are required')
    }
    requireIntParam('startRow', params.startRow, 0)
    const rowLimit = requireIntParam('rowLimit', params.rowLimit, 1, GSC_MAX_ROW_LIMIT) ?? 1_000

    const url = `${API_BASE}/${encodeURIComponent(siteUrl)}/searchAnalytics/query`
    const token = await auth.getAccessToken()
    let response: Response
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          startDate: params.startDate,
          endDate: params.endDate,
          dimensions: params.dimensions,
          type: params.type,
          scope: params.scope,
          dimensionFilterGroups: params.dimensionFilterGroups,
          aggregationType: params.aggregationType,
          rowLimit,
          startRow: params.startRow ?? 0,
          dataState: params.dataState,
        }),
        signal: createTimeoutSignal(options.timeoutMs),
      })
    } catch (error) {
      throw wrapRequestError('gsc', url, error)
    }

    if (!response.ok) await throwApiError('gsc', response)
    try {
      return (await response.json()) as SearchAnalyticsResponse
    } catch (error) {
      throw wrapRequestError('gsc', url, error, 'parse')
    }
  }

  async function searchAnalyticsAll(
    params: SearchAnalyticsParams,
    pagination: { maxRows?: number } = {},
  ): Promise<SearchAnalyticsResponse['rows']> {
    requireIntParam('startRow', params.startRow, 0)
    requireIntParam('rowLimit', params.rowLimit, 1, GSC_MAX_ROW_LIMIT)
    const maxRows = requireIntParam('maxRows', pagination.maxRows, 1) ?? Number.POSITIVE_INFINITY
    const rowLimit = params.rowLimit ?? 10_000
    const allRows: NonNullable<SearchAnalyticsResponse['rows']> = []
    let startRow = params.startRow ?? 0

    while (allRows.length < maxRows) {
      const page = await searchAnalytics({
        ...params,
        rowLimit,
        startRow,
      })
      const rows = page.rows ?? []
      allRows.push(...rows)
      if (rows.length < rowLimit) break
      startRow += rows.length
    }
    return allRows.slice(0, maxRows)
  }

  async function getSitesJson(url: string): Promise<unknown> {
    const token = await auth.getAccessToken()
    let response: Response
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
        signal: createTimeoutSignal(options.timeoutMs),
      })
    } catch (error) {
      throw wrapRequestError('gsc', url, error)
    }

    if (!response.ok) await throwApiError('gsc', response)
    try {
      return await response.json()
    } catch (error) {
      throw wrapRequestError('gsc', url, error, 'parse')
    }
  }

  async function listSites(): Promise<GscSite[]> {
    const entries = asRecord(await getSitesJson(API_BASE))?.siteEntry
    return Array.isArray(entries) ? (entries as GscSite[]) : []
  }

  async function getSite(targetSiteUrl: string = siteUrl): Promise<GscSite> {
    const validatedSiteUrl = validateSiteUrl(targetSiteUrl)
    return (await getSitesJson(
      `${API_BASE}/${encodeURIComponent(validatedSiteUrl)}`,
    )) as GscSite
  }

  async function inspectUrl(
    params: GscInspectUrlParams,
  ): Promise<GscUrlInspectionResult> {
    const inspectionUrl = validateInspectionUrl(params.inspectionUrl)
    const targetSiteUrl =
      params.siteUrl === undefined ? siteUrl : validateSiteUrl(params.siteUrl)
    const languageCode = params.languageCode?.trim()
    if (params.languageCode !== undefined && !languageCode) {
      throw new AnalyticsKitConfigError('languageCode must be a non-empty string')
    }

    const body: Record<string, string> = { inspectionUrl, siteUrl: targetSiteUrl }
    if (languageCode) body.languageCode = languageCode

    const token = await auth.getAccessToken()
    let response: Response
    try {
      response = await fetchImpl(INSPECTION_API_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: createTimeoutSignal(options.timeoutMs),
      })
    } catch (error) {
      throw wrapRequestError('gsc', INSPECTION_API_URL, error)
    }

    if (!response.ok) await throwApiError('gsc', response)
    let payload: unknown
    try {
      payload = await response.json()
    } catch (error) {
      throw wrapRequestError('gsc', INSPECTION_API_URL, error, 'parse')
    }
    return normalizeInspectionResult(payload, INSPECTION_API_URL)
  }

  async function inspectUrls(
    urls: readonly string[],
    params: Omit<GscInspectUrlParams, 'inspectionUrl'> = {},
  ): Promise<GscUrlInspectionResult[]> {
    for (const inspectionUrl of urls) validateInspectionUrl(inspectionUrl)
    const results: GscUrlInspectionResult[] = []
    for (const inspectionUrl of urls) {
      results.push(await inspectUrl({ ...params, inspectionUrl }))
    }
    return results
  }

  return { siteUrl, searchAnalytics, searchAnalyticsAll, listSites, getSite, inspectUrl, inspectUrls }
}

export function validateSiteUrl(siteUrl: string): string {
  if (/^https?:\/\/[^/]+(?:\/[^/]+)*\/$/.test(siteUrl)) {
    return siteUrl
  }
  if (/^sc-domain:[^/\s]+$/.test(siteUrl)) {
    return siteUrl
  }
  if (/^sc-creator-profile:\S+$/.test(siteUrl)) {
    return siteUrl
  }
  throw new AnalyticsKitConfigError(
    `Invalid GSC_SITE_URL "${siteUrl}". Use a URL-prefix property like "https://example.com/" or "https://example.com/blog/", a domain property like "sc-domain:example.com", or a platform property like "sc-creator-profile:tiktok.com/user/xyz".`,
  )
}

function validateInspectionUrl(inspectionUrl: string): string {
  const trimmed = inspectionUrl.trim()
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new AnalyticsKitConfigError(
      `Invalid inspectionUrl "${inspectionUrl}". Pass a fully-qualified http(s) URL.`,
    )
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new AnalyticsKitConfigError(
      `Invalid inspectionUrl "${inspectionUrl}". Pass a fully-qualified http(s) URL.`,
    )
  }
  return trimmed
}

type RawRecord = Record<string, unknown>

function asRecord(value: unknown): RawRecord | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as RawRecord)
    : undefined
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

function normalizeInspectionResult(
  payload: unknown,
  url: string,
): GscUrlInspectionResult {
  const inspection = asRecord(asRecord(payload)?.inspectionResult)
  const raw = asRecord(inspection?.indexStatusResult)
  if (!inspection || !raw) {
    throw new AnalyticsKitError(
      'gsc response is missing inspectionResult.indexStatusResult',
      { platform: 'gsc', kind: 'parse', url },
    )
  }

  const indexStatusResult: GscIndexStatusResult = {
    verdict: (asString(raw.verdict) ?? 'VERDICT_UNSPECIFIED') as GscIndexVerdict,
    robotsTxtState: (asString(raw.robotsTxtState) ??
      'ROBOTS_TXT_STATE_UNSPECIFIED') as GscRobotsTxtState,
    indexingState: (asString(raw.indexingState) ??
      'INDEXING_STATE_UNSPECIFIED') as GscIndexingState,
    pageFetchState: (asString(raw.pageFetchState) ??
      'PAGE_FETCH_STATE_UNSPECIFIED') as GscPageFetchState,
    referringUrls: asStringArray(raw.referringUrls),
    sitemap: asStringArray(raw.sitemap),
  }

  const coverageState = asString(raw.coverageState)
  if (coverageState) indexStatusResult.coverageState = coverageState
  const crawledAs = asString(raw.crawledAs)
  if (crawledAs) indexStatusResult.crawledAs = crawledAs as GscCrawledAs
  const lastCrawlTime = asString(raw.lastCrawlTime)
  if (lastCrawlTime) indexStatusResult.lastCrawlTime = lastCrawlTime
  const googleCanonical = asString(raw.googleCanonical)
  if (googleCanonical) indexStatusResult.googleCanonical = googleCanonical
  const userCanonical = asString(raw.userCanonical)
  if (userCanonical) indexStatusResult.userCanonical = userCanonical

  const inspectionResultLink = asString(inspection.inspectionResultLink)
  return {
    ...(inspectionResultLink ? { inspectionResultLink } : {}),
    indexStatusResult,
    raw: inspection,
  }
}
