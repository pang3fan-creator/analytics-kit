import {
  AnalyticsKitConfigError,
  createConfigGetter,
  createTimeoutSignal,
  requireIntParam,
  validateTimeoutMs,
} from '../config.js'
import { throwApiError, wrapRequestError } from '../errors.js'
import {
  CLARITY_SORT_ENUM,
  type ClarityDimension,
  type ClarityLiveInsights,
  type ListSessionsParams,
  type LiveInsightsParams,
  type NormalizedMetric,
  type RawMetricGroup,
} from './types.js'

const EXPORT_API_BASE = 'https://www.clarity.ms/export-data/api/v1'
const MCP_RECORDINGS_URL = 'https://clarity.microsoft.com/mcp/recordings/sample'

const VALID_DIMENSIONS: readonly ClarityDimension[] = [
  'Browser',
  'Device',
  'Country/Region',
  'OS',
  'Source',
  'Medium',
  'Campaign',
  'Channel',
  'URL',
]

export interface CreateClarityClientOptions {
  apiToken?: string
  env?: Record<string, string | undefined>
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

export interface ClarityClient {
  getLiveInsights(params: LiveInsightsParams): Promise<ClarityLiveInsights>
  getRawLiveInsights(params: LiveInsightsParams): Promise<RawMetricGroup[]>
  listSessions(params: ListSessionsParams): Promise<unknown>
}

export function createClarityClient(
  options: CreateClarityClientOptions = {},
): ClarityClient {
  const apiToken = createConfigGetter(options.env, {
    CLARITY_API_TOKEN: options.apiToken,
  })('CLARITY_API_TOKEN')
  if (!apiToken) {
    throw new AnalyticsKitConfigError(
      'Missing required configuration "CLARITY_API_TOKEN". Generate one in Clarity project Settings > Data Export, then pass it explicitly or set the environment variable.',
    )
  }
  const fetchImpl = options.fetchImpl ?? fetch
  validateTimeoutMs(options.timeoutMs)
  const authHeaders = {
    Authorization: `Bearer ${apiToken}`,
    'Content-Type': 'application/json',
  }

  async function getRawLiveInsights(
    params: LiveInsightsParams,
  ): Promise<RawMetricGroup[]> {
    if (params.numOfDays !== 1 && params.numOfDays !== 2 && params.numOfDays !== 3) {
      throw new AnalyticsKitConfigError('numOfDays must be 1, 2, or 3')
    }
    const dimensions = params.dimensions ?? []
    if (dimensions.length > 3) {
      throw new AnalyticsKitConfigError('At most 3 dimensions are allowed')
    }
    for (const dimension of dimensions) {
      if (!VALID_DIMENSIONS.includes(dimension)) {
        throw new AnalyticsKitConfigError(
          `Invalid dimension "${dimension}". Valid dimensions: ${VALID_DIMENSIONS.join(', ')}`,
        )
      }
    }

    const search = new URLSearchParams({ numOfDays: String(params.numOfDays) })
    dimensions.forEach((dimension, index) => {
      search.set(`dimension${index + 1}`, dimension)
    })

    let response: Response
    try {
      response = await fetchImpl(`${EXPORT_API_BASE}/project-live-insights?${search}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${apiToken}` },
        signal: createTimeoutSignal(options.timeoutMs),
      })
    } catch (error) {
      throw wrapRequestError('clarity', `${EXPORT_API_BASE}/project-live-insights`, error)
    }
    if (!response.ok) await throwApiError('clarity', response)
    try {
      return (await response.json()) as RawMetricGroup[]
    } catch (error) {
      throw wrapRequestError('clarity', `${EXPORT_API_BASE}/project-live-insights`, error, 'parse')
    }
  }

  async function getLiveInsights(
    params: LiveInsightsParams,
  ): Promise<ClarityLiveInsights> {
    const raw = await getRawLiveInsights(params)
    return normalizeLiveInsights(raw, params.dimensions ?? [])
  }

  async function listSessions(params: ListSessionsParams): Promise<unknown> {
    const count = requireIntParam('count', params.count, 1, 250) ?? 100
    const sortBy = params.sortBy ?? 'SessionStart_DESC'
    if (!Object.hasOwn(CLARITY_SORT_ENUM, sortBy)) {
      throw new AnalyticsKitConfigError(
        `Invalid sortBy "${String(sortBy)}". Valid options: ${Object.keys(CLARITY_SORT_ENUM).join(', ')}`,
      )
    }
    const start = toIso(params.start)
    const end = toIso(params.end)
    const filters = { date: { start, end }, ...params.filters }

    let response: Response
    try {
      response = await fetchImpl(MCP_RECORDINGS_URL, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          sortBy: CLARITY_SORT_ENUM[sortBy],
          start,
          end,
          filters,
          count,
        }),
        signal: createTimeoutSignal(options.timeoutMs),
      })
    } catch (error) {
      throw wrapRequestError('clarity', MCP_RECORDINGS_URL, error)
    }
    if (!response.ok) await throwApiError('clarity', response)
    try {
      return await response.json()
    } catch (error) {
      throw wrapRequestError('clarity', MCP_RECORDINGS_URL, error, 'parse')
    }
  }

  return { getLiveInsights, getRawLiveInsights, listSessions }
}

export function normalizeLiveInsights(
  raw: RawMetricGroup[],
  requestedDimensions: readonly ClarityDimension[],
): ClarityLiveInsights {
  return raw.map((group): NormalizedMetric => {
    const metricName = typeof group.metricName === 'string' ? group.metricName : ''
    const rows = (group.information ?? []).map((entry) => {
      const dimensions: Record<string, string> = {}
      const values: Record<string, number | string> = {}
      for (const [key, rawValue] of Object.entries(entry)) {
        const matchedDimension = requestedDimensions.find(
          (dimension) => key.toLowerCase() === dimension.toLowerCase(),
        )
        if (matchedDimension && typeof rawValue !== 'object') {
          dimensions[matchedDimension] = String(rawValue)
          continue
        }
        values[key] = coerceNumber(rawValue)
      }
      return { dimensions, values }
    })
    return { metricName, rows }
  })
}

function coerceNumber(value: unknown): number | string {
  if (typeof value === 'number') return value
  if (typeof value === 'boolean') return value ? 1 : 0
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed !== '' && !Number.isNaN(Number(trimmed))) return Number(trimmed)
    return value
  }
  return String(value ?? '')
}

function toIso(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) {
    throw new AnalyticsKitConfigError(`Invalid date "${String(value)}"`)
  }
  return date.toISOString()
}
