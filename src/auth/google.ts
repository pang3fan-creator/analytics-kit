import { importPKCS8, SignJWT } from 'jose'
import { AnalyticsKitConfigError, createTimeoutSignal, validateTimeoutMs } from '../config.js'
import { AnalyticsKitError, wrapRequestError } from '../errors.js'

const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'

export const GSC_READONLY_SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly'
export const GA4_READONLY_SCOPE = 'https://www.googleapis.com/auth/analytics.readonly'

export interface GoogleTokenProvider {
  getAccessToken(): Promise<string>
}

export const GOOGLE_READONLY_SCOPES: readonly string[] = [
  GSC_READONLY_SCOPE,
  GA4_READONLY_SCOPE,
]

export interface GoogleCredentials {
  clientEmail: string
  privateKey: string
}

export interface GoogleAuthOptions extends GoogleCredentials {
  scopes?: readonly string[]
  fetchImpl?: typeof fetch
  now?: () => number
  timeoutMs?: number
}

interface CachedToken {
  accessToken: string
  expiresAtMs: number
}

const EXPIRY_BUFFER_MS = 60_000

export class GoogleAuth {
  private readonly clientEmail: string
  private readonly privateKey: string
  private readonly scopes: readonly string[]
  private readonly fetchImpl: typeof fetch
  private readonly now: () => number
  private readonly timeoutMs?: number
  private cached: CachedToken | null = null
  private pending: Promise<string> | null = null
  private normalizedKey: string | null = null

  constructor(options: GoogleAuthOptions) {
    validateTimeoutMs(options.timeoutMs)
    this.clientEmail = options.clientEmail
    this.privateKey = options.privateKey
    this.scopes = options.scopes ?? [GSC_READONLY_SCOPE, GA4_READONLY_SCOPE]
    this.fetchImpl = options.fetchImpl ?? fetch
    this.now = options.now ?? Date.now
    this.timeoutMs = options.timeoutMs
  }

  async getAccessToken(): Promise<string> {
    const cached = this.cached
    if (cached && cached.expiresAtMs - EXPIRY_BUFFER_MS > this.now()) {
      return cached.accessToken
    }
    if (!this.pending) {
      this.pending = this.requestToken()
        .then((token) => {
          this.pending = null
          return token
        })
        .catch((error) => {
          this.pending = null
          throw error
        })
    }
    return this.pending
  }

  clearCache(): void {
    this.cached = null
  }

  private async requestToken(): Promise<string> {
    const jwt = await this.signJwt()
    let response: Response
    try {
      response = await this.fetchImpl(GOOGLE_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
          assertion: jwt,
        }),
        signal: createTimeoutSignal(this.timeoutMs),
      })
    } catch (error) {
      throw wrapRequestError('google-auth', GOOGLE_TOKEN_URL, error)
    }

    if (!response.ok) {
      let body: unknown
      try {
        body = await response.json()
      } catch {
        body = undefined
      }
      throw new AnalyticsKitError(
        `Google token exchange failed (HTTP ${response.status})`,
        { platform: 'google-auth', status: response.status, body, url: GOOGLE_TOKEN_URL },
      )
    }

    let data: { access_token?: unknown; expires_in?: unknown }
    try {
      data = (await response.json()) as { access_token?: unknown; expires_in?: unknown }
    } catch (error) {
      throw wrapRequestError('google-auth', GOOGLE_TOKEN_URL, error, 'parse')
    }
    if (typeof data.access_token !== 'string' || !data.access_token) {
      throw new AnalyticsKitError('Google token exchange returned no access_token', {
        platform: 'google-auth',
        url: GOOGLE_TOKEN_URL,
        kind: 'parse',
      })
    }
    const expiresInSec =
      typeof data.expires_in === 'number' ? data.expires_in : 3600

    this.cached = {
      accessToken: data.access_token,
      expiresAtMs: this.now() + expiresInSec * 1000,
    }
    return this.cached.accessToken
  }

  private async signJwt(): Promise<string> {
    if (!this.normalizedKey) {
      this.normalizedKey = normalizePrivateKey(this.privateKey)
    }
    let key: CryptoKey
    try {
      key = await importPKCS8(this.normalizedKey, 'RS256')
    } catch (error) {
      throw new AnalyticsKitConfigError(
        'Invalid service account private key: the PEM content could not be parsed as an RS256 PKCS#8 key',
        { cause: error },
      )
    }
    const issuedAt = Math.floor(this.now() / 1000)
    return new SignJWT({ scope: this.scopes.join(' ') })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
      .setIssuer(this.clientEmail)
      .setAudience(GOOGLE_TOKEN_URL)
      .setIssuedAt(issuedAt)
      .setExpirationTime(issuedAt + 3600)
      .sign(key)
  }
}

const sharedAuthInstances = new Map<string, GoogleAuth>()
const MAX_SHARED_AUTH_INSTANCES = 8
const functionIds = new WeakMap<object, number>()
let nextFunctionId = 1

function functionId(fn: object): string {
  let id = functionIds.get(fn)
  if (!id) {
    id = nextFunctionId++
    functionIds.set(fn, id)
  }
  return String(id)
}

export interface SharedGoogleAuthOptions {
  fetchImpl?: typeof fetch
  now?: () => number
  timeoutMs?: number
}

export function getSharedGoogleAuth(
  credentials: GoogleCredentials,
  scopes: readonly string[],
  options: SharedGoogleAuthOptions = {},
): GoogleAuth {
  const { fetchImpl, now, timeoutMs } = options
  const cacheKey = [
    credentials.clientEmail,
    credentials.privateKey.trim(),
    [...scopes].sort().join(' '),
    fetchImpl ? `fetch:${functionId(fetchImpl)}` : 'default',
    now ? `now:${functionId(now)}` : 'default',
    `timeout:${timeoutMs ?? 'default'}`,
  ].join('::')
  let instance = sharedAuthInstances.get(cacheKey)
  if (!instance) {
    instance = new GoogleAuth({ ...credentials, scopes, fetchImpl, now, timeoutMs })
    sharedAuthInstances.set(cacheKey, instance)
    while (sharedAuthInstances.size > MAX_SHARED_AUTH_INSTANCES) {
      const oldest = sharedAuthInstances.keys().next().value
      if (oldest === undefined) break
      sharedAuthInstances.delete(oldest)
    }
  }
  return instance
}

export function clearSharedGoogleAuth(): void {
  sharedAuthInstances.clear()
}

export function normalizePrivateKey(privateKey: string): string {
  const unescaped = privateKey.includes('\\n') ? privateKey.replace(/\\n/g, '\n') : privateKey
  const trimmed = unescaped.trim()
  if (!trimmed.startsWith('-----BEGIN')) {
    throw new AnalyticsKitConfigError(
      'Invalid service account private key: expected PEM text starting with -----BEGIN PRIVATE KEY-----',
    )
  }
  return trimmed
}
