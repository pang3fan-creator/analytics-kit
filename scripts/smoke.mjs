import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const DIST_URL = new URL('../dist/index.mjs', import.meta.url)
let kit
try {
  kit = await import(DIST_URL.href)
} catch {
  console.error('dist/index.mjs 不存在，请先运行 pnpm build')
  process.exit(1)
}

const {
  createGscClient,
  createGa4Client,
  createClarityClient,
  createBingClient,
  AnalyticsKitError,
  AnalyticsKitConfigError,
} = kit

function loadEnv() {
  const out = {}
  let raw
  try {
    raw = readFileSync(fileURLToPath(new URL('../.env', import.meta.url)), 'utf8')
  } catch {
    console.error('.env 不存在，请在仓库根目录创建（参考 .env.example）')
    process.exit(1)
  }
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq === -1) continue
    let value = trimmed.slice(eq + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    out[trimmed.slice(0, eq).trim()] = value.replaceAll('\\n', '\n')
  }
  return out
}

const env = loadEnv()
const TIMEOUT_MS = 30_000

function describeError(error) {
  if (error instanceof AnalyticsKitConfigError) return `配置错误：${error.message}`
  if (error instanceof AnalyticsKitError) {
    const hints = {
      401: '凭据无效（token 过期/错误）',
      403: '授权缺失：检查服务账号是否已加进对应平台，或日额度已用完',
      404: '资源不存在：核对 siteUrl / propertyId',
      429: '触发限速或日额度用尽',
    }
    const hint =
      error.status !== undefined ? hints[error.status] ?? '' : error.kind === 'timeout' ? '请求超时' : ''
    return `${error.message}${hint ? `\n    ↳ ${hint}` : ''}`
  }
  return error?.message ?? String(error)
}

const results = []

const ONLY = process.env.SMOKE_ONLY
  ? new Set(
      process.env.SMOKE_ONLY.split(',')
        .map((name) => name.trim())
        .filter(Boolean),
    )
  : null

async function runCase(name, fn) {
  if (ONLY && !ONLY.has(name)) return
  process.stdout.write(`[${name}] 测试中...`)
  try {
    const detail = await fn()
    results.push({ name, ok: true, detail })
    console.log(` ✓ ${detail}`)
  } catch (error) {
    results.push({ name, ok: false, detail: describeError(error) })
    console.log(` ✗`)
    console.log(`    ${describeError(error)}`)
  }
}

await runCase('Clarity 实时洞察', async () => {
  const clarity = createClarityClient({ env, timeoutMs: TIMEOUT_MS })
  const insights = await clarity.getLiveInsights({ numOfDays: 1 })
  const total = insights.reduce((sum, m) => sum + m.rows.length, 0)
  return `${insights.length} 个指标组 / 共 ${total} 行数据`
})

await runCase('GSC 搜索表现', async () => {
  const gsc = createGscClient({ env, timeoutMs: TIMEOUT_MS })
  const end = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10)
  const start = new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10)
  const response = await gsc.searchAnalytics({
    startDate: start,
    endDate: end,
    dimensions: ['date'],
    rowLimit: 10,
  })
  const rows = response.rows ?? []
  return `${rows.length} 行${rows.length === 0 ? '（站点近几日无搜索数据，接口连通即视为通过）' : ''}`
})

await runCase('GSC 生成式 AI 范围', async () => {
  const gsc = createGscClient({ env, timeoutMs: TIMEOUT_MS })
  const end = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10)
  const start = new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10)
  const response = await gsc.searchAnalytics({
    startDate: start,
    endDate: end,
    type: 'web',
    scope: 'generativeAi',
    dimensions: ['page'],
    rowLimit: 10,
  })
  const rows = response.rows ?? []
  if (rows.length > 0 && 'position' in rows[0]) {
    throw new Error('generativeAi 响应意外包含 position 字段')
  }
  return `${rows.length} 行${rows.length === 0 ? '（该资源近几日无生成式 AI 数据，接口接受 scope 即视为通过）' : ''}`
})

await runCase('GSC 站点列表', async () => {
  const gsc = createGscClient({ env, timeoutMs: TIMEOUT_MS })
  const sites = await gsc.listSites()
  const current = await gsc.getSite()
  if (current.siteUrl !== gsc.siteUrl) {
    throw new Error(`getSite 返回了意外的 siteUrl: ${current.siteUrl}`)
  }
  const platforms = sites.filter((site) => site.platformProperty)
  return `${sites.length} 个资源，其中平台资源 ${platforms.length} 个${platforms.length === 0 ? '（当前账号未暴露平台资源）' : ''}`
})

await runCase('GSC URL 检查', async () => {
  const gsc = createGscClient({
    env,
    siteUrl: 'sc-domain:tanship.app',
    timeoutMs: TIMEOUT_MS,
  })
  const result = await gsc.inspectUrl({
    inspectionUrl: 'https://tanship.app/',
    languageCode: 'en-US',
  })
  const status = result.indexStatusResult
  return `verdict=${status.verdict} coverageState=${status.coverageState ?? '(absent)'} canonical=${status.googleCanonical ?? '(absent)'}`
})

await runCase('GA4 报表', async () => {
  const ga4 = createGa4Client({ env, timeoutMs: TIMEOUT_MS })
  const report = await ga4.runReport({
    dateRanges: [{ startDate: '7daysAgo', endDate: 'today' }],
    dimensions: [{ name: 'country' }],
    metrics: [{ name: 'sessions' }],
    limit: 5,
  })
  return `rowCount=${report.rowCount ?? 0}，返回 ${(report.rows ?? []).length} 行`
})

await runCase('Bing 排名与流量', async () => {
  const bing = createBingClient({ env, timeoutMs: TIMEOUT_MS })
  const [traffic, queries, pages] = await Promise.all([
    bing.getRankAndTrafficStats(),
    bing.getQueryStats(),
    bing.getPageStats(),
  ])
  if (traffic.length === 0) {
    return `站点 ${bing.siteUrl} 暂无排名数据（接口连通、鉴权通过即视为通过，关键词 ${queries.length} 条/页面 ${pages.length} 条）`
  }
  const latest = traffic[traffic.length - 1]
  return `${traffic.length} 天数据，最新 ${latest.date}: clicks=${latest.clicks} impressions=${latest.impressions}；关键词 ${queries.length} 条，页面 ${pages.length} 条`
})

console.log('\n===== 冒烟测试汇总 =====')
if (results.length === 0) {
  console.error(`SMOKE_ONLY 没有匹配任何用例：${process.env.SMOKE_ONLY}`)
  process.exit(1)
}
for (const r of results) {
  console.log(`${r.ok ? '✓' : '✗'} ${r.name}: ${r.detail}`)
}
const failed = results.filter((r) => !r.ok).length
console.log(`\n${results.length - failed}/${results.length} 通过`)
process.exit(failed > 0 ? 1 : 0)
