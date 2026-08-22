import {
  GOOGLE_READONLY_SCOPES,
  getSharedGoogleAuth,
  type GoogleTokenProvider,
} from '../auth/google.js'
import { AnalyticsKitConfigError, createTimeoutSignal, validateTimeoutMs } from '../config.js'
import { throwApiError } from '../errors.js'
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
  const getter = createGetter(options)
  const siteUrl = validateSiteUrl(requireValue(getter('GSC_SITE_URL'), 'GSC_SITE_URL'))
  const auth =
    options.auth ??
    getSharedGoogleAuth(
      {
        clientEmail: requireValue(getter('GOOGLE_SERVICE_ACCOUNT_EMAIL'), 'GOOGLE_SERVICE_ACCOUNT_EMAIL'),
        privateKey: requireValue(getter('GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY'), 'GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY'),
      },
      GOOGLE_READONLY_SCOPES,
      { fetchImpl: options.fetchImpl },
    )
  const fetchImpl = options.fetchImpl ?? fetch
  validateTimeoutMs(options.timeoutMs)

  async function searchAnalytics(
    params: SearchAnalyticsParams,
  ): Promise<SearchAnalyticsResponse> {
    if (!params.startDate || !params.endDate) {
      throw new AnalyticsKitConfigError('startDate and endDate are required')
    }
    const rowLimit = params.rowLimit ?? 1_000
    if (rowLimit < 1 || rowLimit > GSC_MAX_ROW_LIMIT) {
      throw new AnalyticsKitConfigError(`rowLimit must be between 1 and ${GSC_MAX_ROW_LIMIT}`)
    }

    const url = `${API_BASE}/${encodeURIComponent(siteUrl)}/searchAnalytics/query`
    const token = await auth.getAccessToken()
    const response = await fetchImpl(url, {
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

    if (!response.ok) await throwApiError('gsc', response)
    return (await response.json()) as SearchAnalyticsResponse
  }

  async function searchAnalyticsAll(
    params: SearchAnalyticsParams,
    pagination: { maxRows?: number } = {},
  ): Promise<SearchAnalyticsResponse['rows']> {
    const rowLimit = Math.min(params.rowLimit ?? 10_000, GSC_MAX_ROW_LIMIT)
    const maxRows = pagination.maxRows ?? Number.POSITIVE_INFINITY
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

function createGetter(options: CreateGscClientOptions) {
  return (key: string) => {
    switch (key) {
      case 'GSC_SITE_URL':
        return options.siteUrl ?? options.env?.[key]
      case 'GOOGLE_SERVICE_ACCOUNT_EMAIL':
        return options.clientEmail ?? options.env?.[key]
      case 'GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY':
        return options.privateKey ?? options.env?.[key]
      default:
        return options.env?.[key]
    }
  }
}

function requireValue(value: string | undefined, name: string): string {
  if (!value) {
    throw new AnalyticsKitConfigError(
      `Missing required configuration "${name}". Pass it explicitly or set the environment variable.`,
    )
  }
  return value
}

export function validateSiteUrl(siteUrl: string): string {
  if (/^https:\/\/[^/]+\/$/.test(siteUrl) || /^http:\/\/[^/]+\/$/.test(siteUrl)) {
    return siteUrl
  }
  if (/^sc-domain:[^/\s]+$/.test(siteUrl)) {
    return siteUrl
  }
  throw new AnalyticsKitConfigError(
    `Invalid GSC_SITE_URL "${siteUrl}". Use a URL-prefix property like "https://example.com/" or a domain property like "sc-domain:example.com".`,
  )
}
