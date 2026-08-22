export type EnvLike = Record<string, string | undefined>

export class AnalyticsKitConfigError extends Error {
  constructor(message: string) {
    super(message)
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
    if (override !== undefined && override !== '') return override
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

export function validateTimeoutMs(timeoutMs: number | undefined): void {
  if (timeoutMs === undefined) return
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new AnalyticsKitConfigError(`timeoutMs must be a positive number, got ${timeoutMs}`)
  }
}

export function createTimeoutSignal(timeoutMs: number | undefined): AbortSignal | undefined {
  return timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs)
}
