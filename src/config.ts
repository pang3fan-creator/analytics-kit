export type EnvLike = Record<string, string | undefined>

export class AnalyticsKitConfigError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, { cause: options?.cause })
    this.name = 'AnalyticsKitConfigError'
  }
}

function globalEnv(): EnvLike {
  return (globalThis as { process?: { env?: EnvLike } }).process?.env ?? {}
}

export type ConfigGetter = (key: string) => string | undefined

export function createConfigGetter(
  env: EnvLike | undefined,
  overrides: Record<string, string | undefined> = {},
): ConfigGetter {
  const source = env ?? globalEnv()
  return (key) => {
    const override = overrides[key]
    if (override !== undefined) return override
    return source[key]
  }
}

export function requireConfig(getter: ConfigGetter, key: string): string {
  const value = getter(key)
  if (!value) {
    throw new AnalyticsKitConfigError(
      `Missing required configuration "${key}". Pass it explicitly or set the environment variable.`,
    )
  }
  return value
}

const MAX_TIMEOUT_MS = 2_147_483_647

export function validateTimeoutMs(timeoutMs: number | undefined): void {
  if (timeoutMs === undefined) return
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new AnalyticsKitConfigError(
      `timeoutMs must be a positive integer <= ${MAX_TIMEOUT_MS}, got ${String(timeoutMs)}`,
    )
  }
}

export function requireIntParam(
  name: string,
  value: number | undefined,
  min: number,
  max?: number,
): number | undefined {
  if (value === undefined) return undefined
  if (!Number.isInteger(value) || value < min || (max !== undefined && value > max)) {
    const range = max !== undefined ? ` between ${min} and ${max}` : ` >= ${min}`
    throw new AnalyticsKitConfigError(
      `"${name}" must be an integer${range}, got ${String(value)}`,
    )
  }
  return value
}

export function createTimeoutSignal(timeoutMs: number | undefined): AbortSignal | undefined {
  return timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs)
}
