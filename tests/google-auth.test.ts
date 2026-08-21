import { generateKeyPairSync } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GoogleAuth, normalizePrivateKey } from '../src/auth/google.js'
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

  it('rejects non-PEM input', () => {
    expect(() => normalizePrivateKey('not-a-key')).toThrow(AnalyticsKitError)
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
})
