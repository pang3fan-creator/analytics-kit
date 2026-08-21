export type GscSearchType = 'web' | 'image' | 'video' | 'news' | 'discover' | 'googleNews'

export type GscDimension = 'date' | 'query' | 'page' | 'country' | 'device'

export type GscAggregationType = 'auto' | 'byPage' | 'byProperty'

export type GscDataState = 'final' | 'all'

export type GscFilterOperator =
  | 'equals'
  | 'notEquals'
  | 'contains'
  | 'notContains'
  | 'includingRegex'
  | 'excludingRegex'

export interface GscFilter {
  dimension: GscDimension
  expression: string
  operator?: GscFilterOperator
}

export interface GscFilterGroup {
  groupType?: 'and'
  filters: GscFilter[]
}

export interface SearchAnalyticsParams {
  startDate: string
  endDate: string
  dimensions?: GscDimension[]
  type?: GscSearchType
  dimensionFilterGroups?: GscFilterGroup[]
  aggregationType?: GscAggregationType
  rowLimit?: number
  startRow?: number
  dataState?: GscDataState
}

export interface GscRow {
  keys: string[]
  clicks: number
  impressions: number
  ctr: number
  position: number
}

export interface SearchAnalyticsResponse {
  rows?: GscRow[]
  responseAggregationType?: string
}

export const GSC_MAX_ROW_LIMIT = 25_000
