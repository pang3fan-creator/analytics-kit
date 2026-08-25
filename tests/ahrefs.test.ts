import { describe, expect, it } from 'vitest'
import { createAhrefsClient } from '../src/ahrefs/client.js'
import { AnalyticsKitConfigError } from '../src/config.js'
import { AnalyticsKitError } from '../src/errors.js'

function createMockFetch(responder: (url: URL) => Response) {
  const calls: Array<{ url: string; init: RequestInit }> = []
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const parsed = new URL(String(url))
    calls.push({ url: String(url), init: init ?? {} })
    return responder(parsed)
  }) as typeof fetch
  return { fetchImpl, calls }
}

describe('createAhrefsClient', () => {
  it('throws when the API key is missing', () => {
    expect(() => createAhrefsClient({ env: {} })).toThrow(/AHREFS_API_KEY/)
  })

  it('reads the key from env and sends Bearer auth with target param', async () => {
    const { fetchImpl, calls } = createMockFetch(() =>
      Response.json({
        domain_rating: { domain_rating: 22.0, license: 'http://ahrefs.com/legal/domain-rating-license' },
      }),
    )
    const client = createAhrefsClient({ env: { AHREFS_API_KEY: 'key-1' }, fetchImpl })
    const result = await client.getDomainRating('tanship.app')

    expect(calls[0]?.url).toBe(
      'https://api.ahrefs.com/v3/public/domain-rating-free?target=tanship.app',
    )
    expect((calls[0]?.init.headers as Record<string, string>).Authorization).toBe('Bearer key-1')
    expect(result).toEqual({
      domainRating: 22.0,
      license: 'http://ahrefs.com/legal/domain-rating-license',
    })
  })

  it('requires a non-blank target', async () => {
    const { fetchImpl, calls } = createMockFetch(() => Response.json({}))
    const client = createAhrefsClient({ apiKey: 'k', fetchImpl })
    await expect(client.getDomainRating('   ')).rejects.toThrow(AnalyticsKitConfigError)
    expect(calls).toHaveLength(0)
  })

  it('surfaces subscription-level unauthorized errors', async () => {
    const { fetchImpl } = createMockFetch(() =>
      Response.json(['Error', 'Unauthorized'], { status: 401 }),
    )
    const client = createAhrefsClient({ apiKey: 'public-key', fetchImpl })
    const error = await client.getLimitsAndUsage().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AnalyticsKitError)
    expect((error as AnalyticsKitError).platform).toBe('ahrefs')
    expect((error as AnalyticsKitError).kind).toBe('http')
    expect((error as AnalyticsKitError).status).toBe(401)
    expect((error as AnalyticsKitError).message).toContain('Unauthorized')
  })

  it('parses the official nested limits and usage payload', async () => {
    const { fetchImpl } = createMockFetch(() =>
      Response.json({
        limits_and_usage: {
          api_key_expiration_date: '2027-06-01T00:00:00Z',
          subscription: 'Lite',
          units_limit_api_key: null,
          units_limit_workspace: 100000,
          units_usage_api_key: 4200,
          units_usage_workspace: 8900,
          usage_reset_date: '2026-09-01',
        },
      }),
    )
    const client = createAhrefsClient({ apiKey: 'k', fetchImpl })
    const result = await client.getLimitsAndUsage()
    expect(result).toEqual({
      subscription: 'Lite',
      apiKeyExpirationDate: '2027-06-01T00:00:00Z',
      unitsLimitApiKey: null,
      unitsLimitWorkspace: 100000,
      unitsUsageApiKey: 4200,
      unitsUsageWorkspace: 8900,
      usageResetDate: '2026-09-01',
    })
  })

  it('throws a parse error (not a TypeError) when the payload is null', async () => {
    const { fetchImpl } = createMockFetch(() => Response.json(null))
    const client = createAhrefsClient({ apiKey: 'k', fetchImpl })
    const error = await client.getLimitsAndUsage().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AnalyticsKitError)
    expect((error as AnalyticsKitError).kind).toBe('parse')
    expect((error as AnalyticsKitError).message).toContain('missing limits_and_usage')
  })

  it('throws a parse error when limits_and_usage is null', async () => {
    const { fetchImpl } = createMockFetch(() => Response.json({ limits_and_usage: null }))
    const client = createAhrefsClient({ apiKey: 'k', fetchImpl })
    const error = await client.getLimitsAndUsage().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AnalyticsKitError)
    expect((error as AnalyticsKitError).kind).toBe('parse')
  })

  it('throws a parse error when domain_rating is missing', async () => {
    const { fetchImpl } = createMockFetch(() => Response.json({}))
    const client = createAhrefsClient({ apiKey: 'k', fetchImpl })
    const error = await client.getDomainRating('tanship.app').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AnalyticsKitError)
    expect((error as AnalyticsKitError).kind).toBe('parse')
  })

  it('throws a parse error (not a TypeError) when domain_rating payload is null', async () => {
    const { fetchImpl } = createMockFetch(() => Response.json(null))
    const client = createAhrefsClient({ apiKey: 'k', fetchImpl })
    const error = await client.getDomainRating('tanship.app').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AnalyticsKitError)
    expect((error as AnalyticsKitError).kind).toBe('parse')
  })

  it('passes an abort signal when timeoutMs is configured', async () => {
    const { fetchImpl, calls } = createMockFetch(() =>
      Response.json({ domain_rating: { domain_rating: 1 } }),
    )
    const client = createAhrefsClient({
      apiKey: 'k',
      fetchImpl,
      timeoutMs: 5_000,
    })
    await client.getDomainRating('example.com')
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal)
  })
})
