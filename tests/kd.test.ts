import { describe, expect, it } from 'vitest'
import { createKdClient } from '../src/kd/client.js'
import { AnalyticsKitConfigError } from '../src/config.js'
import { AnalyticsKitError } from '../src/errors.js'

const SAMPLE_RESULT = {
  keyword: 'ai photo editor',
  gl: 'us',
  hl: 'en',
  score: 56.1,
  level: '中等',
  keywordType: 'generic',
  genericScore: null,
  reasons: ['综合 Top9 结果的位置加权竞争强度'],
  keywordVolume: 131750,
  keywordTrend: { domain: 'ezcreate.ai', volume: 131750, estimatedValue: 60010, ratio: 0.455 },
  linkBudget: {
    targetDr: 34,
    quality: { low: 80, mid: 110, high: 170 },
    directory: { low: 280, mid: 450, high: 670 },
    low: 80,
    mid: 110,
    high: 170,
    basis: '按 Ahrefs 官方 KD→引用域曲线由难度分插值',
  },
  details: [
    {
      position: 1,
      domain: 'deepai.org',
      url: 'https://deepai.org/machine-learning-generate/photo',
      title: 'AI Photo Editor - DeepAI',
      pageType: '内页',
      isHomepage: false,
      dr: 79,
      visits: 8608652,
      visitsLabel: '860.9 万',
      strength: 82.4,
      contribution: 53.5,
      kwHit: true,
      kwHitTerm: 'ai',
      kwDataKnown: true,
      kwHitTraffic: 125030,
      searchShare: null,
      titleHit: true,
      dedicated: true,
      sitelinks: false,
      ageYears: 9.7,
      ageLabel: '9.7 年',
      eng: { pct: 11, timeOnSite: 101.9, bounceRate: 0.464, pagePerVisit: 2.8 },
      dataNote: '',
    },
  ],
  cached: true,
  computedAt: 1786948440,
}

function createMockFetch(responder: (url: URL) => Response) {
  const calls: Array<{ url: string; init: RequestInit }> = []
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const parsed = new URL(String(url))
    calls.push({ url: String(url), init: init ?? {} })
    return responder(parsed)
  }) as typeof fetch
  return { fetchImpl, calls }
}

describe('createKdClient', () => {
  it('throws when the API token is missing', () => {
    expect(() => createKdClient({ env: {} })).toThrow(/KD_API_TOKEN/)
  })

  it('rejects non-positive timeoutMs', () => {
    expect(() => createKdClient({ apiToken: 'tok', timeoutMs: 0 })).toThrow(
      AnalyticsKitConfigError,
    )
  })

  it('does not fall back to process.env when an explicit empty token is given', () => {
    const saved = process.env.KD_API_TOKEN
    process.env.KD_API_TOKEN = 'stale-env-token'
    try {
      expect(() => createKdClient({ apiToken: '' })).toThrow(/KD_API_TOKEN/)
    } finally {
      if (saved === undefined) delete process.env.KD_API_TOKEN
      else process.env.KD_API_TOKEN = saved
    }
  })

  it('builds the request with encoded keyword and bearer auth', async () => {
    const { fetchImpl, calls } = createMockFetch(() => Response.json(SAMPLE_RESULT))
    const client = createKdClient({ apiToken: 'tok', fetchImpl })
    const result = await client.estimateKeywordDifficulty({
      keyword: 'ai photo editor',
      gl: 'us',
    })

    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe('https://seo.web.cafe/kd/api/v1/kd?keyword=ai+photo+editor&gl=us')
    expect((calls[0]?.init.headers as Record<string, string>).Authorization).toBe('Bearer tok')
    expect(result.score).toBe(56.1)
    expect(result.level).toBe('中等')
    expect(result.keywordType).toBe('generic')
    expect(result.details[0]?.eng?.pct).toBe(11)
    expect(result.linkBudget?.quality.mid).toBe(110)
  })

  it('passes hl and force parameters', async () => {
    const { fetchImpl, calls } = createMockFetch(() => Response.json(SAMPLE_RESULT))
    const client = createKdClient({ apiToken: 'tok', fetchImpl })
    await client.estimateKeywordDifficulty({
      keyword: 'pdf to excel',
      gl: 'gb',
      hl: 'zh-cn',
      force: true,
    })

    const url = new URL(calls[0]?.url ?? '')
    expect(url.searchParams.get('hl')).toBe('zh-cn')
    expect(url.searchParams.get('gl')).toBe('gb')
    expect(url.searchParams.get('force')).toBe('1')
  })

  it('rejects a blank keyword without hitting the API', async () => {
    const { fetchImpl, calls } = createMockFetch(() => Response.json({}))
    const client = createKdClient({ apiToken: 'tok', fetchImpl })
    await expect(client.estimateKeywordDifficulty({ keyword: '   ' })).rejects.toThrow(
      AnalyticsKitConfigError,
    )
    expect(calls).toHaveLength(0)
  })

  it('returns the markdown report verbatim', async () => {
    const { fetchImpl, calls } = createMockFetch(() => new Response('# 报告\n正文', { status: 200 }))
    const client = createKdClient({ apiToken: 'tok', fetchImpl })
    const report = await client.estimateKeywordDifficultyMarkdown({ keyword: 'ai logo maker' })

    expect(report).toContain('# 报告')
    expect(new URL(calls[0]?.url ?? '').searchParams.get('format')).toBe('markdown')
  })

  it('throws AnalyticsKitError with server error code on failure', async () => {
    const { fetchImpl } = createMockFetch(() =>
      Response.json({ error: 'quota' }, { status: 429 }),
    )
    const client = createKdClient({ apiToken: 'tok', fetchImpl })
    const error = await client
      .estimateKeywordDifficulty({ keyword: 'ai photo editor' })
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AnalyticsKitError)
    expect((error as AnalyticsKitError).platform).toBe('kd')
    expect((error as AnalyticsKitError).status).toBe(429)
    expect((error as AnalyticsKitError).message).toContain('quota')
  })

  it('passes an abort signal when timeoutMs is configured', async () => {
    const { fetchImpl, calls } = createMockFetch(() => Response.json(SAMPLE_RESULT))
    const client = createKdClient({ apiToken: 'tok', fetchImpl, timeoutMs: 5_000 })
    await client.estimateKeywordDifficulty({ keyword: 'ai photo editor' })
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal)
  })
})
