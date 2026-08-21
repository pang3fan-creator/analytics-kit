# analytics-kit

类型安全的网站分析数据查询客户端，用于在 Node.js 项目中查询三个平台的数据：

- **Google Search Console**（搜索表现：点击/展示/排名/CTR）
- **Google Analytics 4**（runReport 报表）
- **Microsoft Clarity**（仪表盘指标 + 实验性会话列表）

零 Node 专有依赖（仅 `jose`），基于全局 `fetch`，可在 Node.js 18+ / Cloudflare Workers / Deno / Bun 中运行。刻意不使用 `googleapis` 等官方包，因为它们依赖的 google-auth-library/gaxios 栈无法可靠运行在 Workers 等 edge 运行时。

## 安装

```bash
pnpm add file:../analytics-kit
# 或发布后 / 推送到 Git 后：
# pnpm add git+ssh://git@github.com/you/analytics-kit.git
```

## 前置配置（一次性）

### Google（GSC + GA4 共用一套服务账号）

1. 在 [Google Cloud Console](https://console.cloud.google.com) 创建项目，启用两个 API：
   - **Search Console API**
   - **Google Analytics Data API**
2. 创建服务账号（IAM → Service Accounts），生成 JSON 密钥并下载。
3. **授权访问数据**（最常见踩坑点，漏掉必 403）：
   - GSC：设置 → 用户和权限 → 添加服务账号邮箱为用户（Restricted 权限即可）
   - GA4：管理 → 属性访问管理 → 添加服务账号邮箱为 Viewer

### Microsoft Clarity

- Clarity 项目 → Settings → Data Export → Generate new API Token（仅项目管理员可操作）
- Token 与单个项目绑定；每个项目需要各自的 token

## 环境变量

| 变量 | 说明 |
|---|---|
| `GOOGLE_SERVICE_ACCOUNT_EMAIL` | 服务账号邮箱（`client_email`） |
| `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` | 服务账号私钥（`private_key`），单行 `\n` 转义自动还原 |
| `GSC_SITE_URL` | GSC 属性：`https://example.com/` 或 `sc-domain:example.com` |
| `GA4_PROPERTY_ID` | GA4 纯数字 Property ID（不是 `G-` 开头的数据流 ID） |
| `CLARITY_API_TOKEN` | Clarity 项目 API Token |

所有变量都可以不设——改为在创建客户端时显式传参（Cloudflare Workers 无 process.env 时用这种方式）。

## 用法

### Google Search Console

```ts
import { createGscClient } from 'analytics-kit'

const gsc = createGscClient() // 自动读环境变量

const result = await gsc.searchAnalytics({
  startDate: '2026-08-01',
  endDate: '2026-08-21',
  dimensions: ['query', 'page'],
  rowLimit: 1000,
})

// 自动分页拉全量（内部循环 startRow）
const allRows = await gsc.searchAnalyticsAll({
  startDate: '2026-08-01',
  endDate: '2026-08-21',
  dimensions: ['query'],
}, { maxRows: 50_000 })
```

结果固定按 clicks 降序；`keys[]` 的顺序与请求的 `dimensions` 一致。

### Google Analytics 4

```ts
import { createGa4Client, toRowObjects } from 'analytics-kit'

const ga4 = createGa4Client()

const report = await ga4.runReport({
  dateRanges: [{ startDate: '29daysAgo', endDate: 'today' }],
  dimensions: [{ name: 'country' }],
  metrics: [{ name: 'sessions' }, { name: 'activeUsers' }],
  returnPropertyQuota: true,
})

// 行转对象：{ country: 'China', sessions: '123', ... }
const rows = toRowObjects(report)

// 自动分页（按 rowCount 循环 offset）
const all = await ga4.runReportAll({
  dateRanges: [{ startDate: '90daysAgo', endDate: 'today' }],
  dimensions: [{ name: 'pagePath' }],
  metrics: [{ name: 'screenPageViews' }],
})
```

GA4 与 GSC 共享同一服务账号凭据时，access token 自动复用缓存。

### Microsoft Clarity

```ts
import { createClarityClient } from 'analytics-kit'

const clarity = createClarityClient()

// 官方 Export API：仅最近 1-3 天，10 次/项目/天
const insights = await clarity.getLiveInsights({
  numOfDays: 3,
  dimensions: ['Device', 'Country/Region'], // 最多 3 个
})

for (const metric of insights) {
  console.log(metric.metricName)          // 如 "Traffic"、"RageClickCount"
  for (const row of metric.rows) {
    console.log(row.dimensions)           // { Device: 'Mobile', ... }
    console.log(row.values)               // 计数字符串已转为数字
  }
}
```

归一化处理了官方响应的已知陷阱：

- 计数字段是 JSON 字符串 → 已转为 number
- 维度回显键名大小写不稳定（如 URL 回显为 `Url`）→ 统一映射回请求时的维度名
- 注意：`totalSessionCount` 包含 bot 会话（`totalBotSessionCount`），人类会话需自行相减；摩擦类指标没有原始计数，只有发生率与 `subTotal/sessionsCount`
- 需要原始结构时改用 `getRawLiveInsights()`

**实验性：会话列表**（走未文档化的 `clarity.microsoft.com/mcp/recordings/sample` 端点，即官方 MCP 服务器所用接口；无 SLA，可能随官方变更失效）：

```ts
const sessions = await clarity.listSessions({
  start: new Date('2026-08-20T00:00:00Z'),
  end: new Date('2026-08-21T00:00:00Z'),
  sortBy: 'SessionDuration_DESC', // 可选，默认 SessionStart_DESC
  count: 100,                     // 上限 250
  filters: {
    deviceType: ['Mobile'],
    rageClickPresent: true,
    deadClickPresent: true,
    javascriptErrors: [''],
  },
})
```

响应结构未文档化，返回解析后的 JSON 原样值。

## Cloudflare Workers 中使用

Workers 没有 `process.env`，创建客户端时显式传配置即可：

```ts
export default {
  async fetch(request: Request, env: Env) {
    const gsc = createGscClient({
      siteUrl: env.GSC_SITE_URL,
      clientEmail: env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
      privateKey: env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY,
    })
    // ...
  },
}
```

## 错误处理

所有 HTTP 失败抛出统一的 `AnalyticsKitError`：

```ts
import { AnalyticsKitError } from 'analytics-kit'

try {
  await gsc.searchAnalytics({ ... })
} catch (error) {
  if (error instanceof AnalyticsKitError) {
    error.platform  // 'gsc' | 'ga4' | 'clarity' | 'google-auth'
    error.status    // HTTP 状态码
    error.body      // 服务端错误体
  }
}
```

## 平台限制速查

| 限制 | GSC | GA4 | Clarity |
|---|---|---|---|
| 单请求行数上限 | 25,000 | 250,000 | 1,000（不可分页） |
| 数据窗口 | 16 个月 | 视属性配置 | **仅最近 3 天** |
| 频率限制 | 1,200 QPM/站点 | 按 token 配额（标准属性约 200k tokens/天） | **10 次/天/项目** |
| 数据延迟 | 2–3 天 | 数小时–1 天 | 数小时 |

Clarity 官方 API 只覆盖近 72 小时且每天仅 10 次调用——若需历史留存，请在业务侧定时调用并将结果持久化到自己的存储。

## 开发

```bash
pnpm test        # vitest 单测（27 个）
pnpm typecheck   # tsc --noEmit
pnpm build       # tsdown 构建 dist/
```

测试通过注入 mock fetch 实现，不发真实网络请求。接入真实凭据的冒烟验证建议在各业务项目中进行。
