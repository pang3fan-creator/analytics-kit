import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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
    expect(validateSiteUrl('https://example.com/blog/')).toBe('https://example.com/blog/')
    expect(validateSiteUrl('https://example.com/docs/v2/')).toBe('https://example.com/docs/v2/')
    expect(validateSiteUrl('sc-domain:example.com')).toBe('sc-domain:example.com')
  })

  it('rejects malformed site URLs', () => {
    expect(() => validateSiteUrl('https://example.com')).toThrow(AnalyticsKitConfigError)
    expect(() => validateSiteUrl('https://example.com/blog')).toThrow(AnalyticsKitConfigError)
    expect(() => validateSiteUrl('example.com/')).toThrow(AnalyticsKitConfigError)
    expect(() => validateSiteUrl('https://example.com//')).toThrow(AnalyticsKitConfigError)
  })
})

describe('process.env fallback', () => {
  const KEYS = ['GSC_SITE_URL', 'GOOGLE_SERVICE_ACCOUNT_EMAIL', 'GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY']
  const savedEnv: Record<string, string | undefined> = {}

  beforeEach(() => {
    for (const key of KEYS) savedEnv[key] = process.env[key]
    process.env.GSC_SITE_URL = 'https://from-env.com/'
    process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = 'env@project.iam.gserviceaccount.com'
    process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY = 'env-key'
  })

  afterEach(() => {
    for (const key of KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key]
      else process.env[key] = savedEnv[key]
    }
  })

  it('reads from process.env when no options are given', () => {
    const client = createGscClient()
    expect(client.siteUrl).toBe('https://from-env.com/')
  })

  it('prefers explicit options over process.env', () => {
    const client = createGscClient({ siteUrl: 'https://explicit.com/' })
    expect(client.siteUrl).toBe('https://explicit.com/')
  })

  it('ignores process.env when an explicit empty env record is given', () => {
    expect(() => createGscClient({ env: {} })).toThrow(/GSC_SITE_URL/)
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

  it('rejects non-integer and overflowing values', () => {
    expect(() => createGscClient({ env: ENV, timeoutMs: 0.5 })).toThrow(AnalyticsKitConfigError)
    expect(() => createGscClient({ env: ENV, timeoutMs: 4_294_967_296 })).toThrow(
      AnalyticsKitConfigError,
    )
  })

  it('does not fall back to process.env when an explicit empty siteUrl is given', () => {
    const saved = process.env.GSC_SITE_URL
    process.env.GSC_SITE_URL = 'https://stale-env.com/'
    try {
      expect(() => createGscClient({ siteUrl: '' })).toThrow(/GSC_SITE_URL/)
    } finally {
      if (saved === undefined) delete process.env.GSC_SITE_URL
      else process.env.GSC_SITE_URL = saved
    }
  })
})

describe('transport error wrapping', () => {
  function namedError(name: string): Error {
    const error = new Error('mock failure')
    error.name = name
    return error
  }

  async function expectKind(kind: string, failingFetch: typeof fetch) {
    const client = createGscClient({ env: ENV, auth: stubAuth, fetchImpl: failingFetch })
    const error = await client
      .searchAnalytics({ startDate: '2026-08-01', endDate: '2026-08-02' })
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AnalyticsKitError)
    expect((error as AnalyticsKitError).kind).toBe(kind)
    return error as AnalyticsKitError
  }

  it('wraps network failures', async () => {
    const error = await expectKind(
      'network',
      (async () => {
        throw new TypeError('fetch failed')
      }) as typeof fetch,
    )
    expect(error.cause).toBeInstanceOf(TypeError)
    expect(error.url).toContain('searchAnalytics/query')
  })

  it('classifies timeout errors', async () => {
    await expectKind('timeout', (async () => {
      throw namedError('TimeoutError')
    }) as typeof fetch)
  })

  it('classifies external aborts', async () => {
    await expectKind('abort', (async () => {
      throw namedError('AbortError')
    }) as typeof fetch)
  })

  it('wraps malformed JSON responses as parse failures', async () => {
    await expectKind('parse', (async () => new Response('<html>oops</html>')) as typeof fetch)
  })
})

describe('pagination validation', () => {
  it('rejects invalid rowLimit in searchAnalytics', async () => {
    const client = createGscClient({ env: ENV, auth: stubAuth })
    await expect(
      client.searchAnalytics({
        startDate: '2026-08-01',
        endDate: '2026-08-02',
        rowLimit: Number.NaN,
      }),
    ).rejects.toThrow(/rowLimit/)
    await expect(
      client.searchAnalytics({
        startDate: '2026-08-01',
        endDate: '2026-08-02',
        rowLimit: 25_001,
      }),
    ).rejects.toThrow(/rowLimit/)
  })

  it('rejects invalid startRow in searchAnalytics', async () => {
    const client = createGscClient({ env: ENV, auth: stubAuth })
    await expect(
      client.searchAnalytics({
        startDate: '2026-08-01',
        endDate: '2026-08-02',
        startRow: -1,
      }),
    ).rejects.toThrow(/startRow/)
  })

  it('rejects invalid maxRows and startRow in searchAnalyticsAll', async () => {
    const client = createGscClient({
      env: ENV,
      auth: stubAuth,
      fetchImpl: (async () => Response.json({ rows: [] })) as typeof fetch,
    })
    await expect(
      client.searchAnalyticsAll(
        { startDate: '2026-08-01', endDate: '2026-08-02' },
        { maxRows: Number.NaN },
      ),
    ).rejects.toThrow(/maxRows/)
    await expect(
      client.searchAnalyticsAll(
        { startDate: '2026-08-01', endDate: '2026-08-02' },
        { maxRows: -1 },
      ),
    ).rejects.toThrow(/maxRows/)
    await expect(
      client.searchAnalyticsAll({ startDate: '2026-08-01', endDate: '2026-08-02', startRow: -5 }),
    ).rejects.toThrow(/startRow/)
  })

  it('rejects over-limit explicit rowLimit in searchAnalyticsAll without hitting the API', async () => {
    let fetchCalls = 0
    const client = createGscClient({
      env: ENV,
      auth: stubAuth,
      fetchImpl: (async () => {
        fetchCalls += 1
        return Response.json({ rows: [] })
      }) as typeof fetch,
    })
    await expect(
      client.searchAnalyticsAll({
        startDate: '2026-08-01',
        endDate: '2026-08-02',
        rowLimit: 25_001,
      }),
    ).rejects.toThrow(/rowLimit/)
    expect(fetchCalls).toBe(0)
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
