import {
  AnalyticsKitConfigError,
  createConfigGetter,
  createTimeoutSignal,
  requireConfig,
  validateTimeoutMs,
} from '../config.js'
import { AnalyticsKitError, type AnalyticsKitErrorOptions, wrapRequestError } from '../errors.js'
import type { AhrefsDomainRating, AhrefsLimitsAndUsage } from './types.js'

const API_BASE = 'https://api.ahrefs.com/v3'

export interface CreateAhrefsClientOptions {
  apiKey?: string
  env?: Record<string, string | undefined>
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

export interface AhrefsClient {
  getDomainRating(target: string): Promise<AhrefsDomainRating>
  getLimitsAndUsage(): Promise<AhrefsLimitsAndUsage>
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

function readNumber(value: unknown): number | undefined {
  const parsed = typeof value === 'string' ? Number(value) : value
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : undefined
}

function extractServerMessage(body: unknown): string | undefined {
  if (typeof body === 'string') return body
  if (Array.isArray(body)) {
    const message = body[1]
    return typeof message === 'string' ? message : undefined
  }
  if (typeof body === 'object' && body !== null) {
    const error = readField(body as RawRecord, 'error')
    if (typeof error === 'string') return error
    const message = readField(body as RawRecord, 'message')
    if (typeof message === 'string') return message
  }
  return undefined
}

async function ensureOk(
  response: Response,
  platform: AnalyticsKitErrorOptions['platform'],
  requestUrl: string,
): Promise<void> {
  if (response.ok) return
  let body: unknown
  try {
    body = await response.json()
  } catch {
    body = undefined
  }
  const serverMessage = extractServerMessage(body)
  const details = [serverMessage, `HTTP ${response.status}`].filter(Boolean).join(' | ')
  throw new AnalyticsKitError(`${platform} request failed (${details})`, {
    platform,
    status: response.status,
    body,
    url: requestUrl,
  })
}

export function createAhrefsClient(options: CreateAhrefsClientOptions = {}): AhrefsClient {
  const getter = createConfigGetter(options.env, {
    AHREFS_API_KEY: options.apiKey,
  })
  const apiKey = requireConfig(getter, 'AHREFS_API_KEY')
  const fetchImpl = options.fetchImpl ?? fetch
  validateTimeoutMs(options.timeoutMs)

  async function request(path: string): Promise<{ response: Response; requestUrl: string }> {
    const url = `${API_BASE}${path}`
    try {
      const response = await fetchImpl(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
        },
        signal: createTimeoutSignal(options.timeoutMs),
      })
      return { response, requestUrl: url }
    } catch (error) {
      throw wrapRequestError('ahrefs', url, error)
    }
  }

  async function getDomainRating(target: string): Promise<AhrefsDomainRating> {
    const trimmed = target.trim()
    if (!trimmed) {
      throw new AnalyticsKitConfigError('target is required')
    }
    const search = new URLSearchParams({ target: trimmed })
    const { response, requestUrl } = await request(`/public/domain-rating-free?${search}`)
    await ensureOk(response, 'ahrefs', requestUrl)
    let payload: unknown
    try {
      payload = await response.json()
    } catch (error) {
      throw wrapRequestError('ahrefs', requestUrl, error, 'parse')
    }
    if (typeof payload !== 'object' || payload === null) {
      throw new AnalyticsKitError('ahrefs response is missing domain_rating', {
        platform: 'ahrefs',
        kind: 'parse',
        url: requestUrl,
      })
    }
    const rating = readField(payload as RawRecord, 'domain_rating') as RawRecord | undefined
    const domainRating = readNumber(readField(rating ?? {}, 'domain_rating'))
    if (domainRating === undefined) {
      throw new AnalyticsKitError('ahrefs response is missing domain_rating', {
        platform: 'ahrefs',
        kind: 'parse',
        url: requestUrl,
      })
    }
    const license = readField(rating ?? {}, 'license')
    return {
      domainRating,
      ...(typeof license === 'string' ? { license } : {}),
    }
  }

  async function getLimitsAndUsage(): Promise<AhrefsLimitsAndUsage> {
    const { response, requestUrl } = await request('/subscription-info/limits-and-usage')
    await ensureOk(response, 'ahrefs', requestUrl)
    let payload: unknown
    try {
      payload = await response.json()
    } catch (error) {
      throw wrapRequestError('ahrefs', requestUrl, error, 'parse')
    }
    if (typeof payload !== 'object' || payload === null) {
      throw new AnalyticsKitError('ahrefs response is missing limits_and_usage', {
        platform: 'ahrefs',
        kind: 'parse',
        url: requestUrl,
      })
    }
    const inner = readField(payload as RawRecord, 'limits_and_usage')
    if (typeof inner !== 'object' || inner === null) {
      throw new AnalyticsKitError('ahrefs response is missing limits_and_usage', {
        platform: 'ahrefs',
        kind: 'parse',
        url: requestUrl,
      })
    }
    const row = inner as RawRecord
    const str = (value: unknown): string | undefined =>
      typeof value === 'string' && value ? value : undefined
    const num = (value: unknown): number | null => readNumber(value) ?? null
    const has = (name: string): boolean => readField(row, name) !== undefined
    const value = (name: string): unknown => readField(row, name)
    return {
      ...(str(value('subscription')) ? { subscription: str(value('subscription')) } : {}),
      ...(str(value('api_key_expiration_date'))
        ? { apiKeyExpirationDate: str(value('api_key_expiration_date')) }
        : {}),
      ...(str(value('usage_reset_date'))
        ? { usageResetDate: str(value('usage_reset_date')) }
        : {}),
      ...(has('units_limit_api_key')
        ? { unitsLimitApiKey: num(value('units_limit_api_key')) }
        : {}),
      ...(has('units_limit_workspace')
        ? { unitsLimitWorkspace: num(value('units_limit_workspace')) }
        : {}),
      ...(has('units_usage_api_key')
        ? { unitsUsageApiKey: readNumber(value('units_usage_api_key')) ?? 0 }
        : {}),
      ...(has('units_usage_workspace')
        ? { unitsUsageWorkspace: num(value('units_usage_workspace')) }
        : {}),
    }
  }

  return { getDomainRating, getLimitsAndUsage }
}
