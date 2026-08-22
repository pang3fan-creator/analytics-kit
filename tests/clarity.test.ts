import { describe, expect, it } from 'vitest'
import { createClarityClient } from '../src/clarity/client.js'
import { CLARITY_SORT_ENUM } from '../src/clarity/types.js'
import { AnalyticsKitConfigError } from '../src/config.js'

describe('createClarityClient', () => {
  it('throws when the API token is missing', () => {
    expect(() => createClarityClient({ env: {} })).toThrow(/CLARITY_API_TOKEN/)
  })

  it('rejects non-positive timeoutMs', () => {
    expect(() => createClarityClient({ apiToken: 'tok', timeoutMs: 0 })).toThrow(
      AnalyticsKitConfigError,
    )
  })

  it('passes an abort signal when timeoutMs is configured', async () => {
    const calls: Array<{ init: RequestInit }> = []
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      calls.push({ init: init ?? {} })
      return Response.json([])
    }) as typeof fetch
    const client = createClarityClient({ apiToken: 'tok', fetchImpl, timeoutMs: 5_000 })
    await client.getLiveInsights({ numOfDays: 1 })
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal)
  })

  it('builds the export URL with encoded dimensions', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = []
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} })
      return Response.json([])
    }) as typeof fetch

    const client = createClarityClient({ apiToken: 'tok', fetchImpl })
    await client.getLiveInsights({
      numOfDays: 3,
      dimensions: ['Device', 'Country/Region'],
    })

    expect(calls[0]?.url).toBe(
      'https://www.clarity.ms/export-data/api/v1/project-live-insights?numOfDays=3&dimension1=Device&dimension2=Country%2FRegion',
    )
    expect((calls[0]?.init.headers as Record<string, string>).Authorization).toBe('Bearer tok')
  })

  it('validates numOfDays and dimension count', async () => {
    const client = createClarityClient({ apiToken: 'tok' })
    await expect(
      client.getLiveInsights({ numOfDays: 5 as never }),
    ).rejects.toThrow(AnalyticsKitConfigError)
    await expect(
      client.getLiveInsights({
        numOfDays: 1,
        dimensions: ['Browser', 'Device', 'OS', 'URL'],
      }),
    ).rejects.toThrow(/At most 3 dimensions/)
    await expect(
      client.getLiveInsights({ numOfDays: 1, dimensions: ['Bogus' as never] }),
    ).rejects.toThrow(/Invalid dimension/)
  })

  it('normalizes string counts and extracts dimensions case-insensitively', async () => {
    const fetchImpl = (async () =>
      Response.json([
        {
          metricName: 'Traffic',
          information: [
            {
              totalSessionCount: '9554',
              totalBotSessionCount: '8369',
              distantUserCount: '189733',
              PagesPerSessionPercentage: 1.0931,
              OS: 'Other',
            },
            {
              totalSessionCount: '291942',
              Url: 'https://example.com/page',
            },
          ],
        },
      ])) as typeof fetch

    const client = createClarityClient({ apiToken: 'tok', fetchImpl })
    const insights = await client.getLiveInsights({
      numOfDays: 1,
      dimensions: ['OS', 'URL'],
    })

    expect(insights).toHaveLength(1)
    const [traffic] = insights
    expect(traffic?.metricName).toBe('Traffic')
    expect(traffic?.rows?.[0]?.dimensions).toEqual({ OS: 'Other' })
    expect(traffic?.rows?.[0]?.values).toEqual({
      totalSessionCount: 9554,
      totalBotSessionCount: 8369,
      distantUserCount: 189733,
      PagesPerSessionPercentage: 1.0931,
    })
    expect(traffic?.rows?.[1]?.dimensions).toEqual({ URL: 'https://example.com/page' })
    expect(traffic?.rows?.[1]?.values).toEqual({ totalSessionCount: 291942 })
  })

  it('posts a correctly shaped recordings request (experimental)', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = []
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} })
      return Response.json([{ sessionId: 'abc' }])
    }) as typeof fetch

    const client = createClarityClient({ apiToken: 'tok', fetchImpl })
    await client.listSessions({
      start: new Date('2026-08-20T00:00:00Z'),
      end: new Date('2026-08-21T00:00:00Z'),
      sortBy: 'SessionDuration_DESC',
      count: 50,
      filters: { deviceType: ['Mobile'], rageClickPresent: true },
    })

    expect(calls[0]?.url).toBe('https://clarity.microsoft.com/mcp/recordings/sample')
    expect(calls[0]?.init.method).toBe('POST')
    const body = JSON.parse(String(calls[0]?.init.body))
    expect(body.sortBy).toBe(CLARITY_SORT_ENUM.SessionDuration_DESC)
    expect(body.start).toBe('2026-08-20T00:00:00.000Z')
    expect(body.end).toBe('2026-08-21T00:00:00.000Z')
    expect(body.count).toBe(50)
    expect(body.filters.date).toEqual({ start: body.start, end: body.end })
    expect(body.filters.deviceType).toEqual(['Mobile'])
    expect(body.filters.rageClickPresent).toBe(true)
  })

  it('validates session count bounds', async () => {
    const client = createClarityClient({ apiToken: 'tok' })
    await expect(
      client.listSessions({
        start: new Date(),
        end: new Date(),
        count: 251,
      }),
    ).rejects.toThrow(/"count" must be an integer between 1 and 250/)
  })

  it('rejects unknown sortBy values without hitting the API', async () => {
    let fetchCalls = 0
    const fetchImpl = (async () => {
      fetchCalls += 1
      return Response.json([])
    }) as typeof fetch
    const client = createClarityClient({ apiToken: 'tok', fetchImpl })
    await expect(
      client.listSessions({
        start: new Date('2026-08-20T00:00:00Z'),
        end: new Date('2026-08-21T00:00:00Z'),
        sortBy: 'Bogus' as never,
      }),
    ).rejects.toThrow(/Invalid sortBy/)
    expect(fetchCalls).toBe(0)
  })

  it('rejects prototype property names as sortBy', async () => {
    let fetchCalls = 0
    const fetchImpl = (async () => {
      fetchCalls += 1
      return Response.json([])
    }) as typeof fetch
    const client = createClarityClient({ apiToken: 'tok', fetchImpl })
    await expect(
      client.listSessions({
        start: new Date(),
        end: new Date(),
        sortBy: 'toString' as never,
      }),
    ).rejects.toThrow(/Invalid sortBy/)
    await expect(
      client.listSessions({
        start: new Date(),
        end: new Date(),
        sortBy: 'constructor' as never,
      }),
    ).rejects.toThrow(/Invalid sortBy/)
    expect(fetchCalls).toBe(0)
  })
})
