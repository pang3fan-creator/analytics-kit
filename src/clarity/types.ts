export type ClarityDimension =
  | 'Browser'
  | 'Device'
  | 'Country/Region'
  | 'OS'
  | 'Source'
  | 'Medium'
  | 'Campaign'
  | 'Channel'
  | 'URL'

export interface LiveInsightsParams {
  numOfDays: 1 | 2 | 3
  dimensions?: ClarityDimension[]
}

export interface RawMetricGroup {
  metricName?: string
  information?: Array<Record<string, unknown>>
}

export interface NormalizedMetricRow {
  dimensions: Record<string, string>
  values: Record<string, number | string>
}

export interface NormalizedMetric {
  metricName: string
  rows: NormalizedMetricRow[]
}

export type ClarityLiveInsights = NormalizedMetric[]

export interface ClarityUrlFilter {
  url: string
  operator:
    | 'contains'
    | 'startsWith'
    | 'endsWith'
    | 'excludes'
    | 'isExactly'
    | 'isExactlyNot'
    | 'matchesRegex'
    | 'excludesRegex'
}

export interface ClarityRangeFilter {
  min?: number | null
  max?: number | null
}

export interface ClarityRecordingFilters {
  date?: { start: string; end: string }
  referringUrl?: string
  userType?: 'NewUser' | 'ReturningUser'
  visitedUrls?: ClarityUrlFilter[]
  entryUrls?: ClarityUrlFilter[]
  exitUrls?: ClarityUrlFilter[]
  country?: string[]
  city?: string[]
  state?: string[]
  deviceType?: Array<'Mobile' | 'Tablet' | 'PC' | 'Email' | 'Other'>
  browser?: string[]
  os?: string[]
  source?: string[]
  medium?: string[]
  campaign?: string[]
  channel?: string[]
  smartEvents?: string[]
  javascriptErrors?: string[]
  clickErrors?: string[]
  deadClickPresent?: boolean
  rageClickPresent?: boolean
  excessiveScrollPresent?: boolean
  quickbackClickPresent?: boolean
  sessionDuration?: ClarityRangeFilter
  scrollDepth?: ClarityRangeFilter
  pagesCount?: ClarityRangeFilter
  sessionClickEventCount?: ClarityRangeFilter
  performanceScore?: ClarityRangeFilter
  largestContentfulPaint?: ClarityRangeFilter
  cumulativeLayoutShift?: ClarityRangeFilter
  firstInputDelay?: ClarityRangeFilter
  [key: string]: unknown
}

export type ClaritySortOption =
  | 'SessionStart_DESC'
  | 'SessionStart_ASC'
  | 'SessionDuration_ASC'
  | 'SessionDuration_DESC'
  | 'SessionClickCount_ASC'
  | 'SessionClickCount_DESC'
  | 'PageCount_ASC'
  | 'PageCount_DESC'

export interface ListSessionsParams {
  start: Date | string
  end: Date | string
  sortBy?: ClaritySortOption
  count?: number
  filters?: Omit<ClarityRecordingFilters, 'date'>
}

export const CLARITY_SORT_ENUM: Record<ClaritySortOption, number> = {
  SessionStart_DESC: 0,
  SessionStart_ASC: 1,
  SessionDuration_ASC: 2,
  SessionDuration_DESC: 3,
  SessionClickCount_ASC: 4,
  SessionClickCount_DESC: 5,
  PageCount_ASC: 6,
  PageCount_DESC: 7,
}
