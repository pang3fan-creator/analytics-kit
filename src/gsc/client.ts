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
import { throwApiError, wrapRequestError } from '../errors.js'
import {
  GSC_MAX_ROW_LIMIT,
  type SearchAnalyticsParams,
  type SearchAnalyticsResponse,
} from './types.js'

const API_BASE = 'https://www.googleapis.com/webmasters/v3/sites'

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

  return { siteUrl, searchAnalytics, searchAnalyticsAll }
}

export function validateSiteUrl(siteUrl: string): string {
  if (/^https?:\/\/[^/]+(?:\/[^/]+)*\/$/.test(siteUrl)) {
    return siteUrl
  }
  if (/^sc-domain:[^/\s]+$/.test(siteUrl)) {
    return siteUrl
  }
  throw new AnalyticsKitConfigError(
    `Invalid GSC_SITE_URL "${siteUrl}". Use a URL-prefix property like "https://example.com/" or "https://example.com/blog/", or a domain property like "sc-domain:example.com".`,
  )
}
