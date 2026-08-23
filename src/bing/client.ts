import {
  AnalyticsKitConfigError,
  createConfigGetter,
  createTimeoutSignal,
  requireConfig,
  validateTimeoutMs,
} from '../config.js'
import { AnalyticsKitError, type AnalyticsKitErrorOptions, wrapRequestError } from '../errors.js'
import type { BingPageRow, BingQueryRow, BingTrafficRow } from './types.js'

const API_BASE = 'https://ssl.bing.com/webmaster/api.svc/json'

export interface CreateBingClientOptions {
  apiKey?: string
  siteUrl?: string
  env?: Record<string, string | undefined>
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

export interface BingClient {
  readonly siteUrl: string
  getRankAndTrafficStats(): Promise<BingTrafficRow[]>
  getQueryStats(): Promise<BingQueryRow[]>
  getPageStats(): Promise<BingPageRow[]>
}

type RawRecord = Record<string, unknown>

function readField(row: RawRecord, ...names: string[]): unknown {
  const lowered = new Map(Object.keys(row).map((key) => [key.toLowerCase(), key]))
  for (const name of names) {
    const actual = lowered.get(name.toLowerCase())
    if (actual !== undefined && row[actual] !== undefined) return row[actual]
  }
  return undefined
}

function toCount(value: unknown): number {
  const parsed = typeof value === 'string' ? Number(value) : value
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : 0
}

function toOptionalCount(value: unknown): number | undefined {
  const parsed = typeof value === 'string' ? Number(value) : value
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : undefined
}

function toIsoDate(value: unknown): string {
  if (typeof value !== 'string') return ''
  const asciiDate = /(\d{4}-\d{2}-\d{2})/.exec(value)
  if (asciiDate) return asciiDate[1]!
  const msDate = /^\/Date\((-?\d+)([+-]\d{4})?\)\/$/.exec(value.trim())
  if (msDate) {
    const epoch = Number(msDate[1])
    const offsetMin = msDate[2] ? Number(msDate[2].slice(1, 3)) * 60 + Number(msDate[2].slice(3, 5)) : 0
    const offsetMs = (msDate[2]?.[0] === '+' ? 1 : -1) * offsetMin * 60_000
    const local = new Date(epoch + offsetMs)
    if (!Number.isNaN(local.getTime())) return local.toISOString().slice(0, 10)
  }
  return ''
}

function redactUrl(url: string): string {
  try {
    const parsed = new URL(url)
    return parsed.origin + parsed.pathname
  } catch {
    return url
  }
}

function unwrapEnvelope(payload: unknown): RawRecord[] {
  if (!Array.isArray(payload)) return []
  return payload.filter(
    (item): item is RawRecord => typeof item === 'object' && item !== null,
  )
}

async function ensureOk(
  response: Response,
  platform: AnalyticsKitErrorOptions['platform'],
  requestUrl: string,
): Promise<void> {
  if (response.ok) return
  let body: unknown
  let serverMessage: string | undefined
  try {
    body = await response.json()
    if (typeof body === 'object' && body !== null) {
      const message = readField(body as RawRecord, 'message')
      if (typeof message === 'string') serverMessage = message
    }
  } catch {
    body = undefined
  }
  const details = [serverMessage, `HTTP ${response.status}`].filter(Boolean).join(' | ')
  throw new AnalyticsKitError(`${platform} request failed (${details})`, {
    platform,
    status: response.status,
    body,
    url: requestUrl,
  })
}

export function validateBingSiteUrl(siteUrl: string): string {
  if (siteUrl.startsWith('sc-domain:')) {
    throw new AnalyticsKitConfigError(
      `Invalid BING_SITE_URL "${siteUrl}". Bing does not support Google's "sc-domain:" syntax; use the URL form verified in Bing Webmaster Tools, e.g. "https://example.com/".`,
    )
  }
  const invalid = (detail?: string) =>
    new AnalyticsKitConfigError(
      `Invalid BING_SITE_URL "${siteUrl}"${detail ? ` (${detail})` : ''}. Use the URL-prefix site registered in Bing Webmaster Tools, e.g. "https://example.com/".`,
    )
  if (!/^https?:\/\//.test(siteUrl)) {
    throw invalid()
  }
  let url: URL
  try {
    url = new URL(siteUrl)
  } catch {
    throw invalid()
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !url.hostname) {
    throw invalid()
  }
  if (url.search) {
    throw invalid('site URL must not contain query parameters')
  }
  if (url.hash) {
    throw invalid('site URL must not contain a fragment')
  }
  if (url.username || url.password) {
    throw invalid('site URL must not contain credentials')
  }
  if (!url.pathname.endsWith('/')) {
    url.pathname = `${url.pathname}/`
  }
  return url.toString()
}

export function createBingClient(options: CreateBingClientOptions = {}): BingClient {
  const getter = createConfigGetter(options.env, {
    BING_API_KEY: options.apiKey,
    BING_SITE_URL: options.siteUrl,
  })
  const apiKey = requireConfig(getter, 'BING_API_KEY')
  const siteUrl = validateBingSiteUrl(requireConfig(getter, 'BING_SITE_URL'))
  const fetchImpl = options.fetchImpl ?? fetch
  validateTimeoutMs(options.timeoutMs)

  async function request(method: string): Promise<{ response: Response; requestUrl: string }> {
    const search = new URLSearchParams({ apikey: apiKey, siteUrl })
    const url = `${API_BASE}/${method}?${search}`
    try {
      const response = await fetchImpl(url, {
        method: 'GET',
        signal: createTimeoutSignal(options.timeoutMs),
      })
      return { response, requestUrl: redactUrl(url) }
    } catch (error) {
      throw wrapRequestError('bing', redactUrl(url), error)
    }
  }

  async function requestRows(method: string): Promise<RawRecord[]> {
    const { response, requestUrl } = await request(method)
    await ensureOk(response, 'bing', requestUrl)
    let payload: unknown
    try {
      payload = ((await response.json()) as RawRecord | undefined)?.d
    } catch (error) {
      throw wrapRequestError('bing', requestUrl, error, 'parse')
    }
    return unwrapEnvelope(payload)
  }

  async function getRankAndTrafficStats(): Promise<BingTrafficRow[]> {
    const rows = await requestRows('GetRankAndTrafficStats')
    return rows.map((row) => ({
      date: toIsoDate(readField(row, 'date')),
      clicks: toCount(readField(row, 'clicks')),
      impressions: toCount(readField(row, 'impressions')),
    }))
  }

  interface Positioned {
    clicks: number
    impressions: number
    date?: string
    avgClickPosition?: number
    avgImpressionPosition?: number
  }

  function readPositioned(row: RawRecord): Positioned {
    const date = toIsoDate(readField(row, 'date'))
    const avgClickPosition = toOptionalCount(readField(row, 'avgclickposition'))
    const avgImpressionPosition = toOptionalCount(readField(row, 'avgimpressionposition'))
    return {
      clicks: toCount(readField(row, 'clicks')),
      impressions: toCount(readField(row, 'impressions')),
      ...(date ? { date } : {}),
      ...(avgClickPosition !== undefined ? { avgClickPosition } : {}),
      ...(avgImpressionPosition !== undefined ? { avgImpressionPosition } : {}),
    }
  }

  async function getQueryStats(): Promise<BingQueryRow[]> {
    const rows = await requestRows('GetQueryStats')
    return rows.map((row) => ({
      query: String(readField(row, 'query') ?? ''),
      ...readPositioned(row),
    }))
  }

  async function getPageStats(): Promise<BingPageRow[]> {
    const rows = await requestRows('GetPageStats')
    return rows.flatMap((row) => {
      const url = readField(row, 'query')
      if (url === undefined) return []
      return [{ url: String(url), ...readPositioned(row) }]
    })
  }

  return { siteUrl, getRankAndTrafficStats, getQueryStats, getPageStats }
}
