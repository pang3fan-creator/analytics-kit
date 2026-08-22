import { generateKeyPairSync } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  clearSharedGoogleAuth,
  getSharedGoogleAuth,
  GoogleAuth,
  normalizePrivateKey,
} from '../src/auth/google.js'
import { createGa4Client } from '../src/ga4/client.js'
import { createGscClient } from '../src/gsc/client.js'
import { AnalyticsKitConfigError } from '../src/config.js'
import { AnalyticsKitError } from '../src/errors.js'

function createRsaPrivateKeyPem(): string {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  return privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
}

function decodeJwtSegment(segment: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'))
}

describe('normalizePrivateKey', () => {
  it('unescapes literal \\n sequences', () => {
    const pem = createRsaPrivateKeyPem()
    const escaped = pem.replaceAll('\n', '\\n')
    expect(normalizePrivateKey(escaped)).toBe(pem.trim())
  })

  it('rejects non-PEM input as a config error', () => {
    expect(() => normalizePrivateKey('not-a-key')).toThrow(AnalyticsKitConfigError)
  })
})

describe('GoogleAuth', () => {
  let privateKeyPem: string

  beforeEach(() => {
    privateKeyPem = createRsaPrivateKeyPem()
  })

  afterEach(() => {
    delete process.env.TEST_VAR
  })

  function createMockFetch(token = 'token-abc') {
    const calls: Array<{ url: string; init: RequestInit }> = []
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} })
      return new Response(JSON.stringify({ access_token: token, expires_in: 3600 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as typeof fetch
    return { fetchImpl, calls }
  }

  it('signs a JWT and exchanges it for an access token', async () => {
    const { fetchImpl, calls } = createMockFetch()
    const auth = new GoogleAuth({
      clientEmail: 'sa@project.iam.gserviceaccount.com',
      privateKey: privateKeyPem,
      scopes: ['scope-a', 'scope-b'],
      fetchImpl,
      now: () => 1_700_000_000_000,
    })

    const token = await auth.getAccessToken()
    expect(token).toBe('token-abc')

    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe('https://oauth2.googleapis.com/token')
    const body = String(calls[0]?.init.body)
    expect(body).toContain('grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer')
    expect(body).toContain('assertion=')

    const assertion = new URLSearchParams(body).get('assertion') ?? ''
    const [header, payload] = assertion.split('.')
    expect(decodeJwtSegment(header!)).toMatchObject({ alg: 'RS256', typ: 'JWT' })
    expect(decodeJwtSegment(payload!)).toMatchObject({
      iss: 'sa@project.iam.gserviceaccount.com',
      aud: 'https://oauth2.googleapis.com/token',
      scope: 'scope-a scope-b',
    })
    expect(payload ? decodeJwtSegment(payload)['iat'] : undefined).toBe(1_700_000_000)
  })

  it('accepts an escaped private key', async () => {
    const { fetchImpl } = createMockFetch()
    const auth = new GoogleAuth({
      clientEmail: 'sa@project.iam.gserviceaccount.com',
      privateKey: privateKeyPem.replaceAll('\n', '\\n'),
      scopes: ['scope-a'],
      fetchImpl,
    })
    await expect(auth.getAccessToken()).resolves.toBe('token-abc')
  })

  it('caches the token until near expiry', async () => {
    const { fetchImpl, calls } = createMockFetch()
    let nowMs = 1_700_000_000_000
    const auth = new GoogleAuth({
      clientEmail: 'sa@project.iam.gserviceaccount.com',
      privateKey: privateKeyPem,
      scopes: ['scope-a'],
      fetchImpl,
      now: () => nowMs,
    })

    await auth.getAccessToken()
    await auth.getAccessToken()
    expect(calls).toHaveLength(1)

    nowMs += 3_500_000
    await auth.getAccessToken()
    expect(calls).toHaveLength(1)

    nowMs += 50_000
    await auth.getAccessToken()
    expect(calls).toHaveLength(2)
  })

  it('throws AnalyticsKitError when the token endpoint fails', async () => {
    const failingFetch = (async () =>
      new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })) as typeof fetch
    const auth = new GoogleAuth({
      clientEmail: 'sa@project.iam.gserviceaccount.com',
      privateKey: privateKeyPem,
      scopes: ['scope-a'],
      fetchImpl: failingFetch,
    })
    await expect(auth.getAccessToken()).rejects.toThrow(AnalyticsKitError)
  })

  it('shares a single token exchange between GSC and GA4 clients', async () => {
    let tokenCalls = 0
    const fetchImpl = (async (url: string | URL | Request) => {
      if (String(url) === 'https://oauth2.googleapis.com/token') {
        tokenCalls += 1
        return new Response(JSON.stringify({ access_token: 'shared-token', expires_in: 3600 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return Response.json({})
    }) as typeof fetch

    const env = {
      GSC_SITE_URL: 'https://example.com/',
      GA4_PROPERTY_ID: '424218561',
      GOOGLE_SERVICE_ACCOUNT_EMAIL: 'shared-sa@project.iam.gserviceaccount.com',
      GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: privateKeyPem,
    }
    const gsc = createGscClient({ env, fetchImpl })
    const ga4 = createGa4Client({ env, fetchImpl })

    await gsc.searchAnalytics({ startDate: '2026-08-01', endDate: '2026-08-02' })
    await ga4.runReport({
      dateRanges: [{ startDate: '2026-08-01', endDate: '2026-08-02' }],
      metrics: [{ name: 'sessions' }],
    })

    expect(tokenCalls).toBe(1)
  })

  it('applies timeoutMs to the token exchange request', async () => {
    const { fetchImpl, calls } = createMockFetch()
    const auth = new GoogleAuth({
      clientEmail: 'sa@project.iam.gserviceaccount.com',
      privateKey: privateKeyPem,
      scopes: ['scope-a'],
      fetchImpl,
      timeoutMs: 8_000,
    })
    await auth.getAccessToken()
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal)
  })

  it('omits the token exchange signal when timeoutMs is not set', async () => {
    const { fetchImpl, calls } = createMockFetch()
    const auth = new GoogleAuth({
      clientEmail: 'sa@project.iam.gserviceaccount.com',
      privateKey: privateKeyPem,
      scopes: ['scope-a'],
      fetchImpl,
    })
    await auth.getAccessToken()
    expect((calls[0]?.init as RequestInit).signal).toBeUndefined()
  })

  it('rejects invalid timeoutMs at construction', () => {
    expect(
      () =>
        new GoogleAuth({
          clientEmail: 'sa@project.iam.gserviceaccount.com',
          privateKey: privateKeyPem,
          scopes: ['scope-a'],
          timeoutMs: 0.5,
        }),
    ).toThrow(AnalyticsKitConfigError)
    expect(
      () =>
        new GoogleAuth({
          clientEmail: 'sa@project.iam.gserviceaccount.com',
          privateKey: privateKeyPem,
          scopes: ['scope-a'],
          timeoutMs: 4_294_967_296,
        }),
    ).toThrow(AnalyticsKitConfigError)
  })

  it('wraps unparseable PEM content as a config error with cause preserved', async () => {
    const { fetchImpl } = createMockFetch()
    const auth = new GoogleAuth({
      clientEmail: 'sa@project.iam.gserviceaccount.com',
      privateKey:
        '-----BEGIN PRIVATE KEY-----\nZm9vYmFy\n-----END PRIVATE KEY-----\n',
      scopes: ['scope-a'],
      fetchImpl,
    })
    const error = await auth.getAccessToken().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AnalyticsKitConfigError)
    expect((error as AnalyticsKitConfigError).cause).toBeDefined()
  })

  it('marks a token response missing access_token as kind parse', async () => {
    const failingFetch = (async () =>
      new Response(JSON.stringify({ expires_in: 3600 }), { status: 200 })) as typeof fetch
    const auth = new GoogleAuth({
      clientEmail: 'sa@project.iam.gserviceaccount.com',
      privateKey: privateKeyPem,
      scopes: ['scope-a'],
      fetchImpl: failingFetch,
    })
    const error = await auth.getAccessToken().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AnalyticsKitError)
    expect((error as AnalyticsKitError).kind).toBe('parse')
  })

  it('wraps network failures during the token exchange', async () => {
    const failingFetch = (async () => {
      throw new TypeError('fetch failed')
    }) as typeof fetch
    const auth = new GoogleAuth({
      clientEmail: 'sa@project.iam.gserviceaccount.com',
      privateKey: privateKeyPem,
      scopes: ['scope-a'],
      fetchImpl: failingFetch,
    })
    const error = await auth.getAccessToken().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AnalyticsKitError)
    expect((error as AnalyticsKitError).platform).toBe('google-auth')
    expect((error as AnalyticsKitError).kind).toBe('network')
  })
})

describe('shared auth instances', () => {
  afterEach(() => {
    clearSharedGoogleAuth()
  })

  it('isolates instances by private key', () => {
    const scopes = ['scope-a']
    const credentialsA = { clientEmail: 'fp-sa@project.iam.gserviceaccount.com', privateKey: 'key-one' }
    const credentialsB = { clientEmail: 'fp-sa@project.iam.gserviceaccount.com', privateKey: 'key-two' }

    const a = getSharedGoogleAuth(credentialsA, scopes)
    const b = getSharedGoogleAuth(credentialsB, scopes)
    expect(b).not.toBe(a)

    const a2 = getSharedGoogleAuth(credentialsA, scopes)
    expect(a2).toBe(a)

    clearSharedGoogleAuth()
    const a3 = getSharedGoogleAuth(credentialsA, scopes)
    expect(a3).not.toBe(a)
  })

  it('isolates instances by timeoutMs', () => {
    clearSharedGoogleAuth()
    const credentials = { clientEmail: 'to-sa@project.iam.gserviceaccount.com', privateKey: 'key' }
    const scopes = ['scope-a']
    const plain = getSharedGoogleAuth(credentials, scopes)
    const timed = getSharedGoogleAuth(credentials, scopes, { timeoutMs: 5_000 })
    expect(timed).not.toBe(plain)
  })

  it('evicts the oldest instance beyond the cache cap', () => {
    clearSharedGoogleAuth()
    const scopes = ['scope-a']
    const first = getSharedGoogleAuth(
      { clientEmail: 'cap-c0@x', privateKey: 'k0' },
      scopes,
    )
    for (let i = 1; i <= 7; i++) {
      getSharedGoogleAuth({ clientEmail: `cap-c${i}@x`, privateKey: `k${i}` }, scopes)
    }
    getSharedGoogleAuth({ clientEmail: 'cap-c8@x', privateKey: 'k8' }, scopes)

    const firstAgain = getSharedGoogleAuth(
      { clientEmail: 'cap-c0@x', privateKey: 'k0' },
      scopes,
    )
    expect(firstAgain).not.toBe(first)
  })
})
