import { describe, expect, it } from 'vitest'
import { createBingClient, validateBingSiteUrl } from '../src/bing/client.js'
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

const OFFICIAL_QUERY_ROW = {
  __type: 'QueryStats:#Microsoft.Bing.Webmaster.Api',
  AvgClickPosition: 18,
  AvgImpressionPosition: 17,
  Clicks: 15,
  Date: '/Date(1316156400000-0700)/',
  Impressions: 100,
  Query: 'schedule maker',
}

describe('validateBingSiteUrl', () => {
  it('rejects Google sc-domain syntax with a hint', () => {
    expect(() => validateBingSiteUrl('sc-domain:tanship.app')).toThrow(
      /does not support Google's "sc-domain:" syntax/,
    )
  })

  it('appends a trailing slash when missing', () => {
    expect(validateBingSiteUrl('https://tanship.app')).toBe('https://tanship.app/')
  })

  it('keeps URL-prefix forms intact', () => {
    expect(validateBingSiteUrl('https://tanship.app/blog/')).toBe(
      'https://tanship.app/blog/',
    )
  })

  it('rejects non-URL values', () => {
    expect(() => validateBingSiteUrl('tanship.app')).toThrow(AnalyticsKitConfigError)
  })

  it('rejects URLs with query parameters', () => {
    expect(() => validateBingSiteUrl('https://example.com?x=1')).toThrow(
      /must not contain query parameters/,
    )
  })

  it('rejects URLs with a fragment', () => {
    expect(() => validateBingSiteUrl('https://example.com/#fragment')).toThrow(
      /must not contain a fragment/,
    )
  })

  it('rejects URLs with credentials', () => {
    expect(() => validateBingSiteUrl('https://user:pass@example.com/')).toThrow(
      /must not contain credentials/,
    )
  })

  it('rejects config-speak URLs without a host', () => {
    expect(() => validateBingSiteUrl('https:example.com')).toThrow(
      AnalyticsKitConfigError,
    )
  })

  it('rejects scheme-relative and other forms without a proper origin', () => {
    expect(() => validateBingSiteUrl('//example.com/')).toThrow(
      AnalyticsKitConfigError,
    )
  })
})

describe('createBingClient', () => {
  it('throws when the API key is missing', () => {
    expect(() => createBingClient({ env: {}, siteUrl: 'https://example.com/' })).toThrow(
      /BING_API_KEY/,
    )
  })

  it('throws when the site URL is missing', () => {
    expect(() => createBingClient({ apiKey: 'k', env: {} })).toThrow(/BING_SITE_URL/)
  })

  it('reads credentials from env and builds the JSON endpoint request', async () => {
    const { fetchImpl, calls } = createMockFetch(() =>
      Response.json({ d: [] }),
    )
    const client = createBingClient({
      env: { BING_API_KEY: 'key-1', BING_SITE_URL: 'https://example.com' },
      fetchImpl,
    })
    await client.getRankAndTrafficStats()

    const url = new URL(calls[0]?.url ?? '')
    expect(url.origin + url.pathname).toBe(
      'https://ssl.bing.com/webmaster/api.svc/json/GetRankAndTrafficStats',
    )
    expect(url.searchParams.get('apikey')).toBe('key-1')
    expect(url.searchParams.get('siteUrl')).toBe('https://example.com/')
    expect(calls[0]?.init.method).toBe('GET')
  })

  it('normalizes rank-and-traffic rows from the d envelope', async () => {
    const { fetchImpl } = createMockFetch(() =>
      Response.json({
        d: [
          { Date: '/Date(1786431600000-0700)/', Clicks: 16, Impressions: 202 },
          { Date: '/Date(1786518000000-0700)/', Clicks: 7, Impressions: 192 },
        ],
      }),
    )
    const client = createBingClient({
      apiKey: 'k',
      siteUrl: 'https://example.com/',
      fetchImpl,
    })
    const rows = await client.getRankAndTrafficStats()
    expect(rows).toEqual([
      { date: '2026-08-11', clicks: 16, impressions: 202 },
      { date: '2026-08-12', clicks: 7, impressions: 192 },
    ])
  })

  it('maps official flat query-stat rows and keeps average positions', async () => {
    const { fetchImpl } = createMockFetch(() =>
      Response.json({ d: [OFFICIAL_QUERY_ROW] }),
    )
    const client = createBingClient({
      apiKey: 'k',
      siteUrl: 'https://example.com/',
      fetchImpl,
    })
    const rows = await client.getQueryStats()
    expect(rows).toEqual([
      {
        query: 'schedule maker',
        clicks: 15,
        impressions: 100,
        date: '2011-09-16',
        avgClickPosition: 18,
        avgImpressionPosition: 17,
      },
    ])
  })

  it('maps page stats from the official Query field', async () => {
    const { fetchImpl, calls } = createMockFetch(() =>
      Response.json({
        d: [
          {
            __type: 'QueryStats:#Microsoft.Bing.Webmaster.Api',
            AvgClickPosition: 0,
            AvgImpressionPosition: 27,
            Clicks: 0,
            Date: '/Date(1399100400000)/',
            Impressions: 1,
            Query: 'https://example.com/shop/',
          },
          { Clicks: 1, Impressions: 2 },
        ],
      }),
    )
    const client = createBingClient({
      apiKey: 'k',
      siteUrl: 'https://example.com/',
      fetchImpl,
    })
    const rows = await client.getPageStats()
    expect(rows).toEqual([
      {
        date: '2014-05-03',
        url: 'https://example.com/shop/',
        clicks: 0,
        impressions: 1,
        avgClickPosition: 0,
        avgImpressionPosition: 27,
      },
    ])
    expect(new URL(calls[0]?.url ?? '').pathname).toContain('/GetPageStats')
  })

  it('preserves the local calendar date for positive UTC offsets', async () => {
    const { fetchImpl } = createMockFetch(() =>
      Response.json({
        d: [{ Date: '/Date(1786377600000+0800)/', Clicks: 1, Impressions: 2 }],
      }),
    )
    const client = createBingClient({
      apiKey: 'k',
      siteUrl: 'https://example.com/',
      fetchImpl,
    })
    const rows = await client.getRankAndTrafficStats()
    expect(rows[0]?.date).toBe('2026-08-11')
    expect(rows[0]?.date).not.toBe('2026-08-10')
  })

  it('never leaks the API key in error details', async () => {
    const { fetchImpl } = createMockFetch(() =>
      Response.json({ ErrorCode: 3, Message: 'InvalidApiKey' }, { status: 400 }),
    )
    const client = createBingClient({
      apiKey: 'secret-key-123',
      siteUrl: 'https://example.com/',
      fetchImpl,
    })
    const error = await client.getRankAndTrafficStats().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AnalyticsKitError)
    expect((error as AnalyticsKitError).status).toBe(400)
    expect((error as AnalyticsKitError).url).not.toContain('secret-key-123')
    expect((error as AnalyticsKitError).url).toBe(
      'https://ssl.bing.com/webmaster/api.svc/json/GetRankAndTrafficStats',
    )
  })

  it('surfaces the server message and status on API errors', async () => {
    const { fetchImpl } = createMockFetch(() =>
      Response.json({ ErrorCode: 2, Message: 'InvalidApiKey' }, { status: 400 }),
    )
    const client = createBingClient({
      apiKey: 'bad',
      siteUrl: 'https://example.com/',
      fetchImpl,
    })
    const error = await client.getRankAndTrafficStats().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AnalyticsKitError)
    expect((error as AnalyticsKitError).platform).toBe('bing')
    expect((error as AnalyticsKitError).kind).toBe('http')
    expect((error as AnalyticsKitError).status).toBe(400)
    expect((error as AnalyticsKitError).message).toContain('InvalidApiKey')
  })

  it('passes an abort signal when timeoutMs is configured', async () => {
    const { fetchImpl, calls } = createMockFetch(() => Response.json({ d: [] }))
    const client = createBingClient({
      apiKey: 'k',
      siteUrl: 'https://example.com/',
      fetchImpl,
      timeoutMs: 5_000,
    })
    await client.getRankAndTrafficStats()
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal)
  })
})
