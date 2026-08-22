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
  GA4_MAX_ROW_LIMIT,
  type ReportRowObject,
  type RunReportParams,
  type RunReportResponse,
} from './types.js'

const API_BASE = 'https://analyticsdata.googleapis.com/v1beta/properties'

export type { GoogleTokenProvider }

export interface CreateGa4ClientOptions {
  propertyId?: string
  clientEmail?: string
  privateKey?: string
  env?: Record<string, string | undefined>
  auth?: GoogleTokenProvider
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

export interface Ga4Client {
  readonly propertyId: string
  runReport(params: RunReportParams): Promise<RunReportResponse>
  runReportAll(
    params: RunReportParams,
    options?: { maxRows?: number; pageSize?: number },
  ): Promise<RunReportResponse['rows']>
}

export function createGa4Client(options: CreateGa4ClientOptions = {}): Ga4Client {
  const getter = createConfigGetter(options.env, {
    GA4_PROPERTY_ID: options.propertyId,
    GOOGLE_SERVICE_ACCOUNT_EMAIL: options.clientEmail,
    GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: options.privateKey,
  })

  const propertyId = validatePropertyId(requireConfig(getter, 'GA4_PROPERTY_ID'))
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

  async function runReport(params: RunReportParams): Promise<RunReportResponse> {
    if (!params.dateRanges?.length) {
      throw new AnalyticsKitConfigError('dateRanges is required')
    }
    if (!params.metrics?.length) {
      throw new AnalyticsKitConfigError('metrics is required')
    }
    const limit =
      requireIntParam('limit', params.limit, 1, GA4_MAX_ROW_LIMIT) ?? 10_000
    const offsetParam = requireOffsetString(params.offset)

    const url = `${API_BASE}/${propertyId}:runReport`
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
          dateRanges: params.dateRanges,
          dimensions: params.dimensions,
          metrics: params.metrics,
          dimensionFilter: params.dimensionFilter,
          metricFilter: params.metricFilter,
          orderBys: params.orderBys,
          limit,
          offset: offsetParam,
          keepEmptyRows: params.keepEmptyRows,
          returnPropertyQuota: params.returnPropertyQuota,
        }),
        signal: createTimeoutSignal(options.timeoutMs),
      })
    } catch (error) {
      throw wrapRequestError('ga4', url, error)
    }

    if (!response.ok) await throwApiError('ga4', response)
    try {
      return (await response.json()) as RunReportResponse
    } catch (error) {
      throw wrapRequestError('ga4', url, error, 'parse')
    }
  }

  async function runReportAll(
    params: RunReportParams,
    pagination: { maxRows?: number; pageSize?: number } = {},
  ): Promise<RunReportResponse['rows']> {
    requireIntParam('limit', params.limit, 1, GA4_MAX_ROW_LIMIT)
    requireIntParam('pageSize', pagination.pageSize, 1, GA4_MAX_ROW_LIMIT)
    const maxRows = requireIntParam('maxRows', pagination.maxRows, 1) ?? Number.POSITIVE_INFINITY
    const pageSize = pagination.pageSize ?? params.limit ?? 10_000
    const allRows: NonNullable<RunReportResponse['rows']> = []
    let offset = parsePaginatedOffset(params.offset) ?? 0

    while (allRows.length < maxRows) {
      const page = await runReport({ ...params, limit: pageSize, offset })
      allRows.push(...(page.rows ?? []))
      const rowCount = page.rowCount ?? allRows.length
      if (allRows.length >= rowCount || (page.rows?.length ?? 0) < pageSize) break
      offset += pageSize
    }
    return allRows.slice(0, maxRows)
  }

  return { propertyId, runReport, runReportAll }
}

export function toRowObjects(
  report: RunReportResponse,
): ReportRowObject[] {
  const dimensionNames = report.dimensionHeaders?.map((header) => header.name) ?? []
  const metricNames = report.metricHeaders?.map((header) => header.name) ?? []

  return (report.rows ?? []).map((row) => {
    const result: Record<string, string> = {}
    row.dimensionValues?.forEach((dimensionValue, index) => {
      const name = dimensionNames[index]
      if (name) result[name] = dimensionValue.value
    })
    row.metricValues?.forEach((metricValue, index) => {
      const name = metricNames[index]
      if (name) result[name] = metricValue.value
    })
    return result
  })
}

function requireOffsetString(offset: number | string | undefined): string | undefined {
  if (offset === undefined) return undefined
  if (typeof offset === 'string') {
    if (!/^\d+$/.test(offset)) {
      throw new AnalyticsKitConfigError(
        `"offset" must be an integer or a decimal digit string, got "${offset}"`,
      )
    }
    return offset
  }
  requireIntParam('offset', offset, 0)
  return String(offset)
}

function parsePaginatedOffset(offset: number | string | undefined): number | undefined {
  const text = requireOffsetString(offset)
  if (text === undefined) return undefined
  const value = Number(text)
  if (!Number.isSafeInteger(value)) {
    throw new AnalyticsKitConfigError(
      `"offset" exceeds the safe integer range supported for pagination, got "${text}"`,
    )
  }
  return value
}

export function validatePropertyId(propertyId: string): string {
  if (!/^\d+$/.test(propertyId)) {
    throw new AnalyticsKitConfigError(
      `Invalid GA4_PROPERTY_ID "${propertyId}". Use the numeric Property ID from GA4 Admin > Property Settings (not the "G-" measurement ID).`,
    )
  }
  return propertyId
}
