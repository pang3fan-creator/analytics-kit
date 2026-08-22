import { describe, expect, it } from 'vitest'
import { createGscClient, validateSiteUrl } from '../src/gsc/client.js'
import { AnalyticsKitConfigError } from '../src/config.js'
import { AnalyticsKitError } from '../src/errors.js'

const ENV = {
  GSC_SITE_URL: 'https://example.com/',
  GOOGLE_SERVICE_ACCOUNT_EMAIL: 'sa@project.iam.gserviceaccount.com',
  GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: 'placeholder-not-used',
}

function createMockFetch(responder: () => Response) {
  const calls: Array<{ url: string; init: RequestInit }> = []
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} })
    return responder()
  }) as typeof fetch
  return { fetchImpl, calls }
}

const stubAuth = { getAccessToken: async () => 'stub-token' }

describe('validateSiteUrl', () => {
  it('accepts URL-prefix and domain properties', () => {
    expect(validateSiteUrl('https://example.com/')).toBe('https://example.com/')
    expect(validateSiteUrl('http://example.com/')).toBe('http://example.com/')
    expect(validateSiteUrl('sc-domain:example.com')).toBe('sc-domain:example.com')
  })

  it('rejects malformed site URLs', () => {
    expect(() => validateSiteUrl('https://example.com')).toThrow(AnalyticsKitConfigError)
    expect(() => validateSiteUrl('example.com/')).toThrow(AnalyticsKitConfigError)
  })
})

describe('timeoutMs', () => {
  it('passes an abort signal when configured', async () => {
    const { fetchImpl, calls } = createMockFetch(() => Response.json({ rows: [] }))
    const client = createGscClient({ env: ENV, auth: stubAuth, fetchImpl, timeoutMs: 5_000 })
    await client.searchAnalytics({ startDate: '2026-08-01', endDate: '2026-08-02' })
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal)
  })

  it('omits the signal when not configured', async () => {
    const { fetchImpl, calls } = createMockFetch(() => Response.json({ rows: [] }))
    const client = createGscClient({ env: ENV, auth: stubAuth, fetchImpl })
    await client.searchAnalytics({ startDate: '2026-08-01', endDate: '2026-08-02' })
    expect(calls[0]?.init.signal).toBeUndefined()
  })

  it('rejects non-positive values', () => {
    expect(() => createGscClient({ env: ENV, timeoutMs: 0 })).toThrow(AnalyticsKitConfigError)
  })
})

describe('createGscClient', () => {
  it('throws when required config is missing', () => {
    expect(() => createGscClient({ env: {} })).toThrow(/GSC_SITE_URL/)
  })

  it('reads config from the env record', () => {
    const client = createGscClient({ env: ENV })
    expect(client.siteUrl).toBe('https://example.com/')
  })

  it('sends a properly encoded request', async () => {
    const { fetchImpl, calls } = createMockFetch(() =>
      Response.json({ rows: [] }),
    )
    const client = createGscClient({ env: ENV, auth: stubAuth, fetchImpl })

    await client.searchAnalytics({
      startDate: '2026-08-01',
      endDate: '2026-08-07',
      dimensions: ['query', 'page'],
      rowLimit: 100,
    })

    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe(
      'https://www.googleapis.com/webmasters/v3/sites/https%3A%2F%2Fexample.com%2F/searchAnalytics/query',
    )
    expect(calls[0]?.init.method).toBe('POST')
    const headers = calls[0]?.init.headers as Record<string, string>
    expect(headers.Authorization).toBe('Bearer stub-token')
    const body = JSON.parse(String(calls[0]?.init.body))
    expect(body).toMatchObject({
      startDate: '2026-08-01',
      endDate: '2026-08-07',
      dimensions: ['query', 'page'],
      rowLimit: 100,
      startRow: 0,
    })
  })

  it('encodes sc-domain site URLs', async () => {
    const { fetchImpl, calls } = createMockFetch(() => Response.json({ rows: [] }))
    const client = createGscClient({
      env: { ...ENV, GSC_SITE_URL: 'sc-domain:example.com' },
      auth: stubAuth,
      fetchImpl,
    })
    await client.searchAnalytics({ startDate: '2026-08-01', endDate: '2026-08-02' })
    expect(calls[0]?.url).toContain('/sites/sc-domain%3Aexample.com/')
  })

  it('paginates searchAnalyticsAll until a short page', async () => {
    let pageIndex = 0
    const { fetchImpl, calls } = createMockFetch(() => {
      pageIndex += 1
      if (pageIndex === 1) {
        return Response.json({ rows: Array.from({ length: 3 }, (_, i) => ({ keys: [String(i)], clicks: i })) })
      }
      return Response.json({ rows: [{ keys: ['x'], clicks: 1 }] })
    })
    const client = createGscClient({ env: ENV, auth: stubAuth, fetchImpl })

    const rows = await client.searchAnalyticsAll({
      startDate: '2026-08-01',
      endDate: '2026-08-07',
      rowLimit: 3,
    })

    expect(calls).toHaveLength(2)
    expect(JSON.parse(String(calls[1]?.init.body)).startRow).toBe(3)
    expect(rows).toHaveLength(4)
  })

  it('respects maxRows in pagination', async () => {
    const { fetchImpl } = createMockFetch(() =>
      Response.json({ rows: Array.from({ length: 5 }, (_, i) => ({ keys: [String(i)] })) }),
    )
    const client = createGscClient({ env: ENV, auth: stubAuth, fetchImpl })
    const rows = await client.searchAnalyticsAll(
      { startDate: '2026-08-01', endDate: '2026-08-07', rowLimit: 5 },
      { maxRows: 7 },
    )
    expect(rows).toHaveLength(7)
  })

  it('throws AnalyticsKitError with server details on failure', async () => {
    const { fetchImpl } = createMockFetch(() =>
      Response.json({ error: { message: 'permission denied' } }, { status: 403 }),
    )
    const client = createGscClient({ env: ENV, auth: stubAuth, fetchImpl })
    const error = await client
      .searchAnalytics({ startDate: '2026-08-01', endDate: '2026-08-07' })
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AnalyticsKitError)
    expect((error as AnalyticsKitError).status).toBe(403)
    expect((error as AnalyticsKitError).message).toContain('permission denied')
  })
})
