export interface DateRange {
  startDate: string
  endDate: string
  name?: string
}

export interface Dimension {
  name: string
}

export interface Metric {
  name: string
}

export type StringFilterMatchType =
  | 'EXACT'
  | 'BEGINS_WITH'
  | 'ENDS_WITH'
  | 'CONTAINS'
  | 'FULL_REGEXP'
  | 'PARTIAL_REGEXP'

export interface StringFilter {
  filterType: 'stringFilter'
  fieldName: string
  stringValue: string
  matchType?: StringFilterMatchType
  caseSensitive?: boolean
}

export interface InListFilter {
  filterType: 'inListFilter'
  fieldName: string
  values: string[]
  caseSensitive?: boolean
}

export interface NumericFilter {
  filterType: 'numericFilter'
  fieldName: string
  operation: 'LESS' | 'GREATER' | 'EQUAL'
  value: { int64Value?: string; doubleValue?: number }
}

export interface BetweenFilter {
  filterType: 'betweenFilter'
  fieldName: string
  fromValue: { int64Value?: string; doubleValue?: number }
  toValue: { int64Value?: string; doubleValue?: number }
}

export type FilterExpression =
  | StringFilter
  | InListFilter
  | NumericFilter
  | BetweenFilter
  | { andGroup?: { expressions: FilterExpression[] } }
  | { orGroup?: { expressions: FilterExpression[] } }
  | { notExpression?: FilterExpression }

export interface OrderByDimension {
  dimension: { dimensionName: string; orderType?: string }
  desc?: boolean
}

export interface OrderByMetric {
  metric: { metricName: string }
  desc?: boolean
}

export type OrderBy = OrderByDimension | OrderByMetric

export interface RunReportParams {
  dateRanges: DateRange[]
  dimensions?: Dimension[]
  metrics: Metric[]
  dimensionFilter?: FilterExpression
  metricFilter?: FilterExpression
  orderBys?: OrderBy[]
  limit?: number
  offset?: number | string
  keepEmptyRows?: boolean
  returnPropertyQuota?: boolean
}

export interface ReportRow {
  dimensionValues?: Array<{ value: string }>
  metricValues?: Array<{ value: string }>
}

export interface PropertyQuota {
  tokensPerDay?: { consumed?: string; remaining?: string }
  tokensPerHour?: { consumed?: string; remaining?: string }
  concurrentRequests?: { consumed?: string; remaining?: string }
  serverErrorsPerProjectPerPropertyPerHour?: { consumed?: string; remaining?: string }
  potentiallyThresholdedRequestsPerHour?: { consumed?: string; remaining?: string }
}

export interface RunReportResponse {
  dimensionHeaders?: Array<{ name: string }>
  metricHeaders?: Array<{ name: string; type: string }>
  rows?: ReportRow[]
  rowCount?: number
  metadata?: { currencyCode?: string; timeZone?: string }
  propertyQuota?: PropertyQuota
}

export const GA4_MAX_ROW_LIMIT = 250_000

export interface ReportRowObject extends Record<string, string> {}
