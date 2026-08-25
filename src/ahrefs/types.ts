export interface AhrefsDomainRating {
  domainRating: number
  license?: string
}

export interface AhrefsLimitsAndUsage {
  subscription?: string
  apiKeyExpirationDate?: string
  unitsLimitApiKey?: number | null
  unitsLimitWorkspace?: number | null
  unitsUsageApiKey?: number
  unitsUsageWorkspace?: number | null
  usageResetDate?: string
}
