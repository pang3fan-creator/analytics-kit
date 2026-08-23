export interface BingTrafficRow {
  date: string
  clicks: number
  impressions: number
}

export interface BingQueryRow {
  date?: string
  query: string
  clicks: number
  impressions: number
  avgClickPosition?: number
  avgImpressionPosition?: number
}

export interface BingPageRow {
  date?: string
  url: string
  clicks: number
  impressions: number
  avgClickPosition?: number
  avgImpressionPosition?: number
}
