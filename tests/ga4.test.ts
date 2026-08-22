import { describe, expect, it } from 'vitest'
import { createGa4Client, toRowObjects, validatePropertyId } from '../src/ga4/client.js'
import { AnalyticsKitConfigError } from '../src/config.js'
import { AnalyticsKitError } from '../src/errors.js'

const ENV = {
  GA4_PROPERTY_ID: '424218561',
  GOOGLE_SERVICE_ACCOUNT_EMAIL: 'sa@project.iam.gserviceaccount.com',
  GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: 'placeholder-not-used',
}

const stubAuth = { getAccessToken: async () => 'stub-token' }

describe('validatePropertyId', () => {
  it('accepts numeric property IDs', () => {
    expect(validatePropertyId('123456')).toBe('123456')
  })

  it('rejects measurement IDs', () => {
    expect(() => validatePropertyId('G-ABC123')).toThrow(AnalyticsKitConfigError)
  })
})

describe('createGa4Client', () => {
  it('throws when required config is missing', () => {
    expect(() => createGa4Client({ env: {} })).toThrow(/GA4_PROPERTY_ID/)
  })

  it('rejects non-positive timeoutMs', () => {
    expect(() => createGa4Client({ env: ENV, timeoutMs: -1 })).toThrow(AnalyticsKitConfigError)
  })

  it('passes an abort signal when timeoutMs is configured', async () => {
    const calls: Array<{ init: RequestInit }> = []
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      calls.push({ init: init ?? {} })
      return Response.json({})
    }) as typeof fetch
    const client = createGa4Client({ env: ENV, auth: stubAuth, fetchImpl, timeoutMs: 5_000 })
    await client.runReport({
      dateRanges: [{ startDate: '2026-08-01', endDate: '2026-08-02' }],
      metrics: [{ name: 'sessions' }],
    })
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal)
  })

  it('sends a runReport request to the right endpoint', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = []
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} })
      return Response.json({
        dimensionHeaders: [{ name: 'country' }],
        metricHeaders: [{ name: 'sessions', type: 'INTEGER' }],
        rows: [{ dimensionValues: [{ value: 'China' }], metricValues: [{ value: '42' }] }],
        rowCount: 1,
      })
    }) as typeof fetch

    const client = createGa4Client({ env: ENV, auth: stubAuth, fetchImpl })
    const report = await client.runReport({
      dateRanges: [{ startDate: '29daysAgo', endDate: 'today' }],
      dimensions: [{ name: 'country' }],
      metrics: [{ name: 'sessions' }],
    })

    expect(calls[0]?.url).toBe(
      'https://analyticsdata.googleapis.com/v1beta/properties/424218561:runReport',
    )
    const body = JSON.parse(String(calls[0]?.init.body))
    expect(body.dateRanges[0]).toMatchObject({ startDate: '29daysAgo', endDate: 'today' })
    expect(body.limit).toBe(10_000)
    expect(report.rows?.[0]?.metricValues?.[0]?.value).toBe('42')
  })

  it('paginates runReportAll using rowCount and offset', async () => {
    let pageIndex = 0
    const calls: Array<{ init: RequestInit }> = []
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      calls.push({ init: init ?? {} })
      pageIndex += 1
      return Response.json({
        rows:
          pageIndex === 1
            ? Array.from({ length: 2 }, (_, i) => ({ metricValues: [{ value: String(i) }] }))
            : [{ metricValues: [{ value: 'last' }] }],
        rowCount: 3,
      })
    }) as typeof fetch

    const client = createGa4Client({ env: ENV, auth: stubAuth, fetchImpl })
    const rows = await client.runReportAll(
      {
        dateRanges: [{ startDate: '2026-07-01', endDate: '2026-07-31' }],
        metrics: [{ name: 'sessions' }],
      },
      { pageSize: 2 },
    )

    expect(rows).toHaveLength(3)
    expect(JSON.parse(String(calls[1]?.init.body)).offset).toBe('2')
  })

  it('converts rows to objects via toRowObjects', () => {
    const report = {
      dimensionHeaders: [{ name: 'country' }, { name: 'device' }],
      metricHeaders: [{ name: 'sessions', type: 'INTEGER' }],
      rows: [
        {
          dimensionValues: [{ value: 'China' }, { value: 'mobile' }],
          metricValues: [{ value: '42' }],
        },
      ],
    }
    expect(toRowObjects(report as never)[0]).toEqual({
      country: 'China',
      device: 'mobile',
      sessions: '42',
    })
  })
})

describe('ga4 validation and error wrapping', () => {
  const PARAMS = {
    dateRanges: [{ startDate: '2026-07-01', endDate: '2026-07-31' }],
    metrics: [{ name: 'sessions' }],
  }

  it('rejects non-finite or out-of-range limit', async () => {
    const client = createGa4Client({ env: ENV, auth: stubAuth })
    await expect(client.runReport({ ...PARAMS, limit: Number.NaN })).rejects.toThrow(
      /"limit" must be an integer/,
    )
    await expect(client.runReport({ ...PARAMS, limit: 250_001 })).rejects.toThrow(/limit/)
  })

  it('rejects invalid offset in runReport without hitting the API', async () => {
    let fetchCalls = 0
    const fetchImpl = (async () => {
      fetchCalls += 1
      return Response.json({})
    }) as typeof fetch
    const client = createGa4Client({ env: ENV, auth: stubAuth, fetchImpl })

    await expect(client.runReport({ ...PARAMS, offset: -1 })).rejects.toThrow(/offset/)
    await expect(client.runReport({ ...PARAMS, offset: Number.NaN })).rejects.toThrow(/offset/)
    await expect(client.runReport({ ...PARAMS, offset: 'abc' })).rejects.toThrow(/offset/)
    await expect(client.runReport({ ...PARAMS, offset: '10' })).resolves.toBeDefined()
    expect(fetchCalls).toBe(1)
  })

  it('only accepts canonical offset formats and sends them as decimal strings', async () => {
    const bodies: Array<{ offset?: string }> = []
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)))
      return Response.json({})
    }) as typeof fetch
    const client = createGa4Client({ env: ENV, auth: stubAuth, fetchImpl })

    for (const bad of ['', '0x10', '1.0', ' 10 ', '+5', '10abc']) {
      await expect(client.runReport({ ...PARAMS, offset: bad })).rejects.toThrow(
        /"offset" must be an integer or a decimal digit string/,
      )
    }
    expect(bodies).toHaveLength(0)

    await client.runReport({ ...PARAMS, offset: '10' })
    await client.runReport({ ...PARAMS, offset: 16 })
    expect(bodies.map((body) => body.offset)).toEqual(['10', '16'])
  })

  it('preserves int64-scale digit strings without precision loss in runReport', async () => {
    let sentOffset: string | undefined
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      sentOffset = JSON.parse(String(init?.body)).offset
      return Response.json({})
    }) as typeof fetch
    const client = createGa4Client({ env: ENV, auth: stubAuth, fetchImpl })

    await client.runReport({ ...PARAMS, offset: '9223372036854775807' })
    expect(sentOffset).toBe('9223372036854775807')
  })

  it('rejects offsets beyond the safe integer range for pagination', async () => {
    let fetchCalls = 0
    const fetchImpl = (async () => {
      fetchCalls += 1
      return Response.json({})
    }) as typeof fetch
    const client = createGa4Client({ env: ENV, auth: stubAuth, fetchImpl })

    await expect(
      client.runReportAll({ ...PARAMS, offset: '9223372036854775807' }),
    ).rejects.toThrow(/safe integer range/)
    expect(fetchCalls).toBe(0)
  })

  it('rejects invalid runReportAll pagination options without hitting the API', async () => {
    let fetchCalls = 0
    const fetchImpl = (async () => {
      fetchCalls += 1
      return Response.json({})
    }) as typeof fetch
    const client = createGa4Client({ env: ENV, auth: stubAuth, fetchImpl })

    await expect(client.runReportAll(PARAMS, { pageSize: Number.NaN })).rejects.toThrow(
      /pageSize/,
    )
    await expect(client.runReportAll(PARAMS, { maxRows: 0 })).rejects.toThrow(/maxRows/)
    await expect(client.runReportAll({ ...PARAMS, offset: -3 })).rejects.toThrow(/offset/)
    await expect(client.runReportAll({ ...PARAMS, offset: 'not-a-number' })).rejects.toThrow(
      /offset/,
    )
    expect(fetchCalls).toBe(0)
  })

  it('rejects over-limit explicit limit in runReportAll without hitting the API', async () => {
    let fetchCalls = 0
    const fetchImpl = (async () => {
      fetchCalls += 1
      return Response.json({})
    }) as typeof fetch
    const client = createGa4Client({ env: ENV, auth: stubAuth, fetchImpl })

    await expect(client.runReportAll({ ...PARAMS, limit: 250_001 })).rejects.toThrow(/limit/)
    expect(fetchCalls).toBe(0)
  })

  it('wraps network failures with kind network', async () => {
    const fetchImpl = (async () => {
      throw new TypeError('fetch failed')
    }) as typeof fetch
    const client = createGa4Client({ env: ENV, auth: stubAuth, fetchImpl })
    const error = await client.runReport(PARAMS).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AnalyticsKitError)
    expect((error as AnalyticsKitError).platform).toBe('ga4')
    expect((error as AnalyticsKitError).kind).toBe('network')
  })
})
