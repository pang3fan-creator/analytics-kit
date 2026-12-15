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
  it('accepts URL-prefix, domain, and platform properties', () => {
    expect(validateSiteUrl('https://example.com/')).toBe('https://example.com/')
    expect(validateSiteUrl('http://example.com/')).toBe('http://example.com/')
    expect(validateSiteUrl('https://example.com/blog/')).toBe('https://example.com/blog/')
    expect(validateSiteUrl('https://example.com/docs/v2/')).toBe('https://example.com/docs/v2/')
    expect(validateSiteUrl('sc-domain:example.com')).toBe('sc-domain:example.com')
    expect(validateSiteUrl('sc-creator-profile:tiktok.com/user/xyz')).toBe(
      'sc-creator-profile:tiktok.com/user/xyz',
    )
    expect(validateSiteUrl('sc-creator-profile:youtube.com/channel/UC123')).toBe(
      'sc-creator-profile:youtube.com/channel/UC123',
    )
  })

  it('rejects malformed site URLs', () => {
    expect(() => validateSiteUrl('https://example.com')).toThrow(AnalyticsKitConfigError)
    expect(() => validateSiteUrl('https://example.com/blog')).toThrow(AnalyticsKitConfigError)
    expect(() => validateSiteUrl('example.com/')).toThrow(AnalyticsKitConfigError)
    expect(() => validateSiteUrl('https://example.com//')).toThrow(AnalyticsKitConfigError)
    expect(() => validateSiteUrl('sc-creator-profile:')).toThrow(AnalyticsKitConfigError)
    expect(() => validateSiteUrl('sc-creator-profile:tiktok.com/user xyz')).toThrow(
      AnalyticsKitConfigError,
    )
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

describe('generative AI scope', () => {
  it('forwards scope with the webMultimodal search type', async () => {
    const { fetchImpl, calls } = createMockFetch(() => Response.json({ rows: [] }))
    const client = createGscClient({ env: ENV, auth: stubAuth, fetchImpl })

    await client.searchAnalytics({
      startDate: '2026-11-01',
      endDate: '2026-11-30',
      type: 'webMultimodal',
      scope: 'generativeAi',
      dimensions: ['page'],
      rowLimit: 10,
    })

    const body = JSON.parse(String(calls[0]?.init.body))
    expect(body).toMatchObject({
      type: 'webMultimodal',
      scope: 'generativeAi',
      dimensions: ['page'],
      rowLimit: 10,
    })
  })

  it('omits scope when unset so existing requests keep the API default', async () => {
    const { fetchImpl, calls } = createMockFetch(() => Response.json({ rows: [] }))
    const client = createGscClient({ env: ENV, auth: stubAuth, fetchImpl })

    await client.searchAnalytics({ startDate: '2026-11-01', endDate: '2026-11-30' })

    expect(JSON.parse(String(calls[0]?.init.body))).not.toHaveProperty('scope')
  })

  it('forwards scope through searchAnalyticsAll pagination', async () => {
    let page = 0
    const { fetchImpl, calls } = createMockFetch(() => {
      page += 1
      return Response.json({
        rows: page === 1 ? [{ keys: ['https://example.com/a'], clicks: 1 }] : [],
      })
    })
    const client = createGscClient({ env: ENV, auth: stubAuth, fetchImpl })

    await client.searchAnalyticsAll(
      {
        startDate: '2026-11-01',
        endDate: '2026-11-30',
        type: 'web',
        scope: 'generativeAi',
        rowLimit: 1,
      },
      { maxRows: 5 },
    )

    expect(calls).toHaveLength(2)
    for (const call of calls) {
      expect(JSON.parse(String(call.init.body)).scope).toBe('generativeAi')
    }
  })
})

describe('sites', () => {
  const SITES_URL = 'https://www.googleapis.com/webmasters/v3/sites'
  const WEB_SITE = {
    siteUrl: 'https://example.com/',
    permissionLevel: 'siteOwner',
  }
  const PLATFORM_SITE = {
    siteUrl: 'sc-creator-profile:tiktok.com/user/xyz',
    permissionLevel: 'siteFullUser',
    platformProperty: { platform: 'tiktok', handle: '@example' },
  }

  it('lists website and platform properties', async () => {
    const { fetchImpl, calls } = createMockFetch(() =>
      Response.json({ siteEntry: [WEB_SITE, PLATFORM_SITE] }),
    )
    const client = createGscClient({ env: ENV, auth: stubAuth, fetchImpl })

    await expect(client.listSites()).resolves.toEqual([WEB_SITE, PLATFORM_SITE])
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe(SITES_URL)
    expect(calls[0]?.init.method).toBe('GET')
    const headers = calls[0]?.init.headers as Record<string, string>
    expect(headers.Authorization).toBe('Bearer stub-token')
  })

  it('returns an empty array when siteEntry is absent', async () => {
    const { fetchImpl } = createMockFetch(() => Response.json({}))
    const client = createGscClient({ env: ENV, auth: stubAuth, fetchImpl })

    await expect(client.listSites()).resolves.toEqual([])
  })

  it('gets a site using the configured platform property URL', async () => {
    const { fetchImpl, calls } = createMockFetch(() => Response.json(PLATFORM_SITE))
    const client = createGscClient({
      env: { ...ENV, GSC_SITE_URL: PLATFORM_SITE.siteUrl },
      auth: stubAuth,
      fetchImpl,
    })

    await expect(client.getSite()).resolves.toEqual(PLATFORM_SITE)
    expect(calls[0]?.url).toBe(`${SITES_URL}/${encodeURIComponent(PLATFORM_SITE.siteUrl)}`)
  })

  it('gets a site by explicit URL and validates it before sending a request', async () => {
    const { fetchImpl, calls } = createMockFetch(() => Response.json(WEB_SITE))
    const client = createGscClient({ env: ENV, auth: stubAuth, fetchImpl })

    await expect(client.getSite('sc-domain:example.com')).resolves.toEqual(WEB_SITE)
    expect(calls[0]?.url).toBe(`${SITES_URL}/sc-domain%3Aexample.com`)
    await expect(client.getSite('not-a-site-url')).rejects.toThrow(/Invalid GSC_SITE_URL/)
    expect(calls).toHaveLength(1)
  })

  it('surfaces HTTP errors from the Sites API', async () => {
    const { fetchImpl } = createMockFetch(() =>
      Response.json({ error: { message: 'permission denied' } }, { status: 403 }),
    )
    const client = createGscClient({ env: ENV, auth: stubAuth, fetchImpl })

    const error = await client.listSites().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AnalyticsKitError)
    expect((error as AnalyticsKitError).status).toBe(403)
    expect((error as AnalyticsKitError).message).toContain('permission denied')
  })

  it('wraps malformed Sites API responses as parse failures', async () => {
    const { fetchImpl } = createMockFetch(() => new Response('<html>oops</html>'))
    const client = createGscClient({ env: ENV, auth: stubAuth, fetchImpl })

    const error = await client.getSite().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AnalyticsKitError)
    expect((error as AnalyticsKitError).kind).toBe('parse')
  })
})

describe('inspectUrl', () => {
  const INSPECTION_URL = 'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect'

  const INSPECTION_PAYLOAD = {
    inspectionResult: {
      inspectionResultLink:
        'https://search.google.com/search-console/inspect?resource_id=sc-domain%3Aexample.com',
      indexStatusResult: {
        verdict: 'NEUTRAL',
        coverageState: 'Crawled - currently not indexed',
        robotsTxtState: 'ALLOWED',
        indexingState: 'INDEXING_ALLOWED',
        pageFetchState: 'SUCCESSFUL',
        lastCrawlTime: '2026-08-20T10:00:00Z',
        crawledAs: 'MOBILE',
        googleCanonical: 'https://example.com/',
        userCanonical: 'https://example.com/',
        referringUrls: ['https://example.com/blog/'],
        sitemap: ['https://example.com/sitemap.xml'],
      },
    },
  }

  it('sends the inspection request and normalizes the result', async () => {
    const { fetchImpl, calls } = createMockFetch(() => Response.json(INSPECTION_PAYLOAD))
    const client = createGscClient({ env: ENV, auth: stubAuth, fetchImpl })

    const result = await client.inspectUrl({
      inspectionUrl: 'https://example.com/blog/post',
      languageCode: 'en-US',
    })

    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe(INSPECTION_URL)
    expect(calls[0]?.init.method).toBe('POST')
    const headers = calls[0]?.init.headers as Record<string, string>
    expect(headers.Authorization).toBe('Bearer stub-token')
    expect(headers['Content-Type']).toBe('application/json')
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      inspectionUrl: 'https://example.com/blog/post',
      siteUrl: 'https://example.com/',
      languageCode: 'en-US',
    })
    expect(result).toEqual({
      ...INSPECTION_PAYLOAD.inspectionResult,
      raw: INSPECTION_PAYLOAD.inspectionResult,
    })
  })

  it('accepts a per-call siteUrl override and omits languageCode when unset', async () => {
    const { fetchImpl, calls } = createMockFetch(() => Response.json(INSPECTION_PAYLOAD))
    const client = createGscClient({ env: ENV, auth: stubAuth, fetchImpl })

    await client.inspectUrl({
      inspectionUrl: 'https://example.com/blog/post',
      siteUrl: 'sc-domain:example.com',
    })

    const body = JSON.parse(String(calls[0]?.init.body))
    expect(body.siteUrl).toBe('sc-domain:example.com')
    expect(body.languageCode).toBeUndefined()
  })

  it('keeps absent optional fields absent and defaults arrays to empty', async () => {
    const payload = {
      inspectionResult: {
        indexStatusResult: {
          verdict: 'FAIL',
          robotsTxtState: 'ROBOTS_TXT_STATE_UNSPECIFIED',
          indexingState: 'INDEXING_STATE_UNSPECIFIED',
          pageFetchState: 'NOT_FOUND',
        },
      },
    }
    const { fetchImpl } = createMockFetch(() => Response.json(payload))
    const client = createGscClient({ env: ENV, auth: stubAuth, fetchImpl })

    const result = await client.inspectUrl({ inspectionUrl: 'https://example.com/missing' })

    expect(result).toEqual({
      indexStatusResult: {
        verdict: 'FAIL',
        robotsTxtState: 'ROBOTS_TXT_STATE_UNSPECIFIED',
        indexingState: 'INDEXING_STATE_UNSPECIFIED',
        pageFetchState: 'NOT_FOUND',
        referringUrls: [],
        sitemap: [],
      },
      raw: payload.inspectionResult,
    })
    expect('coverageState' in result.indexStatusResult).toBe(false)
  })

  it('passes through amp/rich results via raw', async () => {
    const payload = {
      inspectionResult: {
        indexStatusResult: {
          verdict: 'PASS',
          coverageState: 'Submitted and indexed',
          robotsTxtState: 'ALLOWED',
          indexingState: 'INDEXING_ALLOWED',
          pageFetchState: 'SUCCESSFUL',
        },
        richResultsResult: { detectedItems: [{ richResultType: 'Product snippets' }] },
        ampResult: { verdict: 'PASS' },
      },
    }
    const { fetchImpl } = createMockFetch(() => Response.json(payload))
    const client = createGscClient({ env: ENV, auth: stubAuth, fetchImpl })

    const result = await client.inspectUrl({ inspectionUrl: 'https://example.com/amp' })

    expect(result.raw).toEqual(payload.inspectionResult)
    expect(result.raw.richResultsResult).toEqual({
      detectedItems: [{ richResultType: 'Product snippets' }],
    })
  })

  it('surfaces 403 permission errors as AnalyticsKitError', async () => {
    const { fetchImpl } = createMockFetch(() =>
      Response.json(
        { error: { code: 403, message: 'User does not have sufficient permission for site' } },
        { status: 403 },
      ),
    )
    const client = createGscClient({ env: ENV, auth: stubAuth, fetchImpl })

    const error = await client
      .inspectUrl({ inspectionUrl: 'https://example.com/blog/post' })
      .catch((e: unknown) => e)

    expect(error).toBeInstanceOf(AnalyticsKitError)
    expect((error as AnalyticsKitError).platform).toBe('gsc')
    expect((error as AnalyticsKitError).status).toBe(403)
    expect((error as AnalyticsKitError).message).toContain('sufficient permission')
  })

  it('surfaces 404 errors as AnalyticsKitError', async () => {
    const { fetchImpl } = createMockFetch(() =>
      Response.json(
        { error: { code: 404, message: 'Requested entity was not found.' } },
        { status: 404 },
      ),
    )
    const client = createGscClient({ env: ENV, auth: stubAuth, fetchImpl })

    const error = await client
      .inspectUrl({ inspectionUrl: 'https://example.com/blog/post' })
      .catch((e: unknown) => e)

    expect(error).toBeInstanceOf(AnalyticsKitError)
    expect((error as AnalyticsKitError).status).toBe(404)
    expect((error as AnalyticsKitError).message).toContain('not found')
  })

  it('throws a parse error when indexStatusResult is missing', async () => {
    const { fetchImpl } = createMockFetch(() => Response.json({ inspectionResult: {} }))
    const client = createGscClient({ env: ENV, auth: stubAuth, fetchImpl })

    const error = await client
      .inspectUrl({ inspectionUrl: 'https://example.com/blog/post' })
      .catch((e: unknown) => e)

    expect(error).toBeInstanceOf(AnalyticsKitError)
    expect((error as AnalyticsKitError).kind).toBe('parse')
    expect((error as AnalyticsKitError).message).toContain('indexStatusResult')
  })

  it('wraps network failures', async () => {
    const client = createGscClient({
      env: ENV,
      auth: stubAuth,
      fetchImpl: (async () => {
        throw new TypeError('fetch failed')
      }) as typeof fetch,
    })

    const error = await client
      .inspectUrl({ inspectionUrl: 'https://example.com/blog/post' })
      .catch((e: unknown) => e)

    expect(error).toBeInstanceOf(AnalyticsKitError)
    expect((error as AnalyticsKitError).kind).toBe('network')
    expect((error as AnalyticsKitError).url).toBe(INSPECTION_URL)
  })

  it('rejects invalid inputs before calling the API', async () => {
    let fetchCalls = 0
    const client = createGscClient({
      env: ENV,
      auth: stubAuth,
      fetchImpl: (async () => {
        fetchCalls += 1
        return Response.json(INSPECTION_PAYLOAD)
      }) as typeof fetch,
    })

    await expect(
      client.inspectUrl({ inspectionUrl: 'example.com/blog/post' }),
    ).rejects.toThrow(AnalyticsKitConfigError)
    await expect(
      client.inspectUrl({ inspectionUrl: 'ftp://example.com/blog/post' }),
    ).rejects.toThrow(AnalyticsKitConfigError)
    await expect(
      client.inspectUrl({
        inspectionUrl: 'https://example.com/blog/post',
        siteUrl: 'https://example.com',
      }),
    ).rejects.toThrow(/Invalid GSC_SITE_URL/)
    await expect(
      client.inspectUrl({
        inspectionUrl: 'https://example.com/blog/post',
        languageCode: '   ',
      }),
    ).rejects.toThrow(/languageCode/)
    expect(fetchCalls).toBe(0)
  })

  it('validates the whole batch before sending any request', async () => {
    let fetchCalls = 0
    const client = createGscClient({
      env: ENV,
      auth: stubAuth,
      fetchImpl: (async () => {
        fetchCalls += 1
        return Response.json(INSPECTION_PAYLOAD)
      }) as typeof fetch,
    })

    await expect(
      client.inspectUrls(['https://example.com/a', 'https://example.com/b', 'not-a-url']),
    ).rejects.toThrow(AnalyticsKitConfigError)
    expect(fetchCalls).toBe(0)
  })

  it('inspects a batch sequentially and preserves order', async () => {
    let inFlight = 0
    let maxInFlight = 0
    const calls: Array<{ url: string; init: RequestInit }> = []
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} })
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      await Promise.resolve()
      inFlight -= 1
      return Response.json(INSPECTION_PAYLOAD)
    }) as typeof fetch
    const client = createGscClient({ env: ENV, auth: stubAuth, fetchImpl })

    const results = await client.inspectUrls(
      ['https://example.com/a', 'https://example.com/b'],
      { siteUrl: 'sc-domain:example.com', languageCode: 'en-US' },
    )

    expect(calls).toHaveLength(2)
    expect(
      calls.map((call) => JSON.parse(String(call.init.body)).inspectionUrl),
    ).toEqual(['https://example.com/a', 'https://example.com/b'])
    for (const call of calls) {
      expect(call.url).toBe(INSPECTION_URL)
      expect(JSON.parse(String(call.init.body))).toMatchObject({
        siteUrl: 'sc-domain:example.com',
        languageCode: 'en-US',
      })
    }
    expect(maxInFlight).toBe(1)
    expect(results).toHaveLength(2)
  })

  it('stops a batch on the first failure', async () => {
    let requestCount = 0
    const { fetchImpl } = createMockFetch(() => {
      requestCount += 1
      if (requestCount === 2) {
        return Response.json({ error: { message: 'permission denied' } }, { status: 403 })
      }
      return Response.json(INSPECTION_PAYLOAD)
    })
    const client = createGscClient({ env: ENV, auth: stubAuth, fetchImpl })

    const error = await client
      .inspectUrls([
        'https://example.com/a',
        'https://example.com/b',
        'https://example.com/c',
      ])
      .catch((e: unknown) => e)

    expect(error).toBeInstanceOf(AnalyticsKitError)
    expect((error as AnalyticsKitError).status).toBe(403)
    expect(requestCount).toBe(2)
  })

  it('returns an empty array for an empty batch without calling the API', async () => {
    const { fetchImpl, calls } = createMockFetch(() => Response.json(INSPECTION_PAYLOAD))
    const client = createGscClient({ env: ENV, auth: stubAuth, fetchImpl })

    await expect(client.inspectUrls([])).resolves.toEqual([])
    expect(calls).toHaveLength(0)
  })
})
