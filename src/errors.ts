export interface AnalyticsKitErrorOptions {
  platform: 'gsc' | 'ga4' | 'clarity' | 'google-auth' | 'kd'
  status?: number
  body?: unknown
  url?: string
  cause?: unknown
}

export class AnalyticsKitError extends Error {
  readonly platform: AnalyticsKitErrorOptions['platform']
  readonly status?: number
  readonly body?: unknown
  readonly url?: string

  constructor(message: string, options: AnalyticsKitErrorOptions) {
    super(message, { cause: options.cause })
    this.name = 'AnalyticsKitError'
    this.platform = options.platform
    this.status = options.status
    this.body = options.body
    this.url = options.url
  }
}

export async function throwApiError(
  platform: AnalyticsKitErrorOptions['platform'],
  response: Response,
): Promise<never> {
  let body: unknown
  try {
    const text = await response.text()
    try {
      body = JSON.parse(text)
    } catch {
      body = text.slice(0, 500)
    }
  } catch {
    body = undefined
  }

  const serverMessage =
    typeof body === 'object' && body !== null && 'error' in body
      ? extractErrorMessage((body as Record<string, unknown>).error)
      : undefined

  const details = [serverMessage, `HTTP ${response.status}`]
    .filter(Boolean)
    .join(' | ')

  throw new AnalyticsKitError(
    `${platform} request failed (${details})`,
    { platform, status: response.status, body, url: response.url },
  )
}

function extractErrorMessage(error: unknown): string | undefined {
  if (typeof error === 'string') return error
  if (typeof error !== 'object' || error === null) return undefined
  const record = error as Record<string, unknown>
  if (typeof record.message === 'string') return record.message
  return undefined
}
