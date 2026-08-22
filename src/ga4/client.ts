import {
  GOOGLE_READONLY_SCOPES,
  getSharedGoogleAuth,
  type GoogleTokenProvider,
} from '../auth/google.js'
import { AnalyticsKitConfigError, createTimeoutSignal, validateTimeoutMs } from '../config.js'
import { throwApiError } from '../errors.js'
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
  const getter = (key: string) => {
    switch (key) {
      case 'GA4_PROPERTY_ID':
        return options.propertyId ?? options.env?.[key]
      case 'GOOGLE_SERVICE_ACCOUNT_EMAIL':
        return options.clientEmail ?? options.env?.[key]
      case 'GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY':
        return options.privateKey ?? options.env?.[key]
      default:
        return options.env?.[key]
    }
  }

  const propertyId = validatePropertyId(requireValue(getter('GA4_PROPERTY_ID'), 'GA4_PROPERTY_ID'))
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

  async function runReport(params: RunReportParams): Promise<RunReportResponse> {
    if (!params.dateRanges?.length) {
      throw new AnalyticsKitConfigError('dateRanges is required')
    }
    if (!params.metrics?.length) {
      throw new AnalyticsKitConfigError('metrics is required')
    }
    const limit = params.limit ?? 10_000
    if (limit < 1 || limit > GA4_MAX_ROW_LIMIT) {
      throw new AnalyticsKitConfigError(`limit must be between 1 and ${GA4_MAX_ROW_LIMIT}`)
    }

    const url = `${API_BASE}/${propertyId}:runReport`
    const token = await auth.getAccessToken()
    const response = await fetchImpl(url, {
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
        offset: params.offset !== undefined ? String(params.offset) : undefined,
        keepEmptyRows: params.keepEmptyRows,
        returnPropertyQuota: params.returnPropertyQuota,
      }),
      signal: createTimeoutSignal(options.timeoutMs),
    })

    if (!response.ok) await throwApiError('ga4', response)
    return (await response.json()) as RunReportResponse
  }

  async function runReportAll(
    params: RunReportParams,
    pagination: { maxRows?: number; pageSize?: number } = {},
  ): Promise<RunReportResponse['rows']> {
    const pageSize = Math.min(pagination.pageSize ?? params.limit ?? 10_000, GA4_MAX_ROW_LIMIT)
    const maxRows = pagination.maxRows ?? Number.POSITIVE_INFINITY
    const allRows: NonNullable<RunReportResponse['rows']> = []
    let offset = typeof params.offset === 'string' ? Number(params.offset) : (params.offset ?? 0)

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

function requireValue(value: string | undefined, name: string): string {
  if (!value) {
    throw new AnalyticsKitConfigError(
      `Missing required configuration "${name}". Pass it explicitly or set the environment variable.`,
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
