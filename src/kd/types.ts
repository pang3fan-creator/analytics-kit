export type KdLevel = '极易' | '容易' | '中等' | '困难' | '极难'

export type KdKeywordType = 'generic' | 'brand'

export interface KdTrend {
  domain: string
  volume: number
  estimatedValue: number
  ratio: number
}

export interface KdLinkBudgetTrack {
  low: number
  mid: number
  high: number
}

export interface KdLinkBudget {
  targetDr: number
  quality: KdLinkBudgetTrack
  directory: KdLinkBudgetTrack
  low?: number
  mid?: number
  high?: number
  basis?: string
}

export interface KdEngagement {
  pct: number | null
  timeOnSite: number | null
  bounceRate: number | null
  pagePerVisit: number | null
}

export interface KdDetailRow {
  position: number
  domain: string
  url?: string
  title?: string
  pageType?: string
  isHomepage?: boolean
  dr?: number
  visits?: number
  visitsLabel?: string
  strength?: number
  contribution?: number
  kwHit?: boolean
  kwHitTerm?: string
  kwDataKnown?: boolean
  kwHitTraffic?: number
  searchShare?: number | null
  titleHit?: boolean
  dedicated?: boolean
  sitelinks?: boolean
  ageYears?: number | null
  ageLabel?: string
  eng?: KdEngagement | null
  dataNote?: string
}

export interface KdEstimateResult {
  keyword: string
  gl: string
  hl: string
  score: number
  level: KdLevel
  keywordType: KdKeywordType
  genericScore: number | null
  reasons: string[]
  keywordVolume: number | null
  keywordTrend: KdTrend | null
  linkBudget: KdLinkBudget | null
  details: KdDetailRow[]
  cached: boolean
  computedAt: number
}

export interface KdEstimateParams {
  keyword: string
  gl?: string
  hl?: string
  force?: boolean
}
