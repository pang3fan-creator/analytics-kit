import {
  AnalyticsKitConfigError,
  createConfigGetter,
  createTimeoutSignal,
  validateTimeoutMs,
} from '../config.js'
import { throwApiError, wrapRequestError } from '../errors.js'
import { type KdEstimateParams, type KdEstimateResult } from './types.js'

const API_BASE = 'https://seo.web.cafe/kd/api/v1'

export interface CreateKdClientOptions {
  apiToken?: string
  env?: Record<string, string | undefined>
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

export interface KdClient {
  estimateKeywordDifficulty(params: KdEstimateParams): Promise<KdEstimateResult>
  estimateKeywordDifficultyMarkdown(params: KdEstimateParams): Promise<string>
}

export function createKdClient(options: CreateKdClientOptions = {}): KdClient {
  const apiToken = createConfigGetter(options.env, {
    KD_API_TOKEN: options.apiToken,
  })('KD_API_TOKEN')
  if (!apiToken) {
    throw new AnalyticsKitConfigError(
      'Missing required configuration "KD_API_TOKEN". Generate one at https://seo.web.cafe/kd (requires Web.Cafe login), then pass it explicitly or set the environment variable.',
    )
  }
  const fetchImpl = options.fetchImpl ?? fetch
  validateTimeoutMs(options.timeoutMs)

  async function request(
    params: KdEstimateParams,
    format: 'json' | 'markdown',
  ): Promise<Response> {
    const keyword = params.keyword?.trim()
    if (!keyword) {
      throw new AnalyticsKitConfigError('keyword is required')
    }
    const search = new URLSearchParams({ keyword })
    if (params.gl) search.set('gl', params.gl)
    if (params.hl) search.set('hl', params.hl)
    if (params.force) search.set('force', '1')
    if (format === 'markdown') search.set('format', 'markdown')

    const url = `${API_BASE}/kd?${search}`
    try {
      return await fetchImpl(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${apiToken}` },
        signal: createTimeoutSignal(options.timeoutMs),
      })
    } catch (error) {
      throw wrapRequestError('kd', url, error)
    }
  }

  async function estimateKeywordDifficulty(
    params: KdEstimateParams,
  ): Promise<KdEstimateResult> {
    const response = await request(params, 'json')
    if (!response.ok) await throwApiError('kd', response)
    try {
      return (await response.json()) as KdEstimateResult
    } catch (error) {
      throw wrapRequestError('kd', response.url, error, 'parse')
    }
  }

  async function estimateKeywordDifficultyMarkdown(
    params: KdEstimateParams,
  ): Promise<string> {
    const response = await request(params, 'markdown')
    if (!response.ok) await throwApiError('kd', response)
    try {
      return await response.text()
    } catch (error) {
      throw wrapRequestError('kd', response.url, error)
    }
  }

  return { estimateKeywordDifficulty, estimateKeywordDifficultyMarkdown }
}
