import type { Handler } from '@netlify/functions'
import {
  clearSessionCookieHeader,
  createSessionToken,
  isAuthenticated,
  passwordsMatch,
  sessionCookieHeader,
} from './_lib/auth.ts'
import { connectBlobs } from './_lib/blobs.ts'
import { gigStore } from './_lib/gigStore.ts'
import type { GigImageUpload, GigInput } from './_lib/gigTypes.ts'
import { validateGigInput } from './_lib/gigTypes.ts'
import { json, noStoreHeaders, readJsonBody } from './_lib/http.ts'
import { newsStore } from './_lib/store.ts'
import type { HomeBannerInput, HomeBannersInput, NewsPostInput } from './_lib/types.ts'
import { BANNER_COLORS, isBannerColor } from './_lib/types.ts'

function unauthorized() {
  return json(401, { error: 'Unauthorized' }, noStoreHeaders())
}

function requireAuth(cookieHeader: string | undefined) {
  return isAuthenticated(cookieHeader)
}

function validateInput(body: Partial<NewsPostInput>): string | null {
  if (!body.title?.trim()) return 'Title is required'
  if (!body.slug?.trim()) return 'Slug is required'
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(body.slug.trim())) {
    return 'Slug must be lowercase letters, numbers, and hyphens'
  }
  return null
}

function validateCtaHref(ctaHref: string): string | null {
  if (!ctaHref) return null
  const ok =
    ctaHref.startsWith('/') ||
    ctaHref.startsWith('https://') ||
    ctaHref.startsWith('http://') ||
    ctaHref.startsWith('mailto:')
  if (!ok) {
    return 'CTA link must be a site path (/…), http(s) URL, or mailto:'
  }
  return null
}

function validateBannerItem(
  body: Partial<HomeBannerInput>,
  index: number,
): string | null {
  const label = `Banner ${index + 1}`
  const enabled = Boolean(body.enabled)
  const text = (body.text ?? '').trim()
  const ctaLabel = (body.ctaLabel ?? '').trim()
  const ctaHref = (body.ctaHref ?? '').trim()

  if (enabled && !text) {
    return `${label}: text is required when enabled`
  }

  if (ctaLabel && !ctaHref) {
    return `${label}: CTA link is required when a CTA label is set`
  }
  if (ctaHref && !ctaLabel) {
    return `${label}: CTA label is required when a CTA link is set`
  }

  if (body.color != null && !isBannerColor(body.color)) {
    return `${label}: colour must be one of ${BANNER_COLORS.join(', ')}`
  }

  const hrefError = validateCtaHref(ctaHref)
  if (hrefError) return `${label}: ${hrefError}`

  return null
}

function validateBannersInput(body: Partial<HomeBannersInput>): string | null {
  if (!Array.isArray(body.items)) {
    return 'Banners list is required'
  }
  if (body.items.length > 12) {
    return 'A maximum of 12 banners is allowed'
  }
  for (let i = 0; i < body.items.length; i++) {
    const error = validateBannerItem(body.items[i] ?? {}, i)
    if (error) return error
  }
  return null
}

export const handler: Handler = async (event) => {
  connectBlobs(event)
  if (event.httpMethod === 'OPTIONS') {
    return json(204, null)
  }

  const action = event.queryStringParameters?.action
  const cookies = event.headers.cookie || event.headers.Cookie

  try {
    if (event.httpMethod === 'POST' && action === 'login') {
      const body = await readJsonBody<{ password?: string }>(event.body)
      if (!body.password || !passwordsMatch(body.password)) {
        return json(401, { error: 'Invalid password' }, noStoreHeaders())
      }
      const token = createSessionToken()
      return json(
        200,
        { ok: true },
        {
          ...noStoreHeaders(),
          'Set-Cookie': sessionCookieHeader(token),
        },
      )
    }

    if (event.httpMethod === 'POST' && action === 'logout') {
      return json(
        200,
        { ok: true },
        {
          ...noStoreHeaders(),
          'Set-Cookie': clearSessionCookieHeader(),
        },
      )
    }

    if (event.httpMethod === 'GET' && action === 'me') {
      if (!requireAuth(cookies)) return unauthorized()
      return json(200, { ok: true }, noStoreHeaders())
    }

    if (!requireAuth(cookies)) return unauthorized()

    if (action === 'banner') {
      if (event.httpMethod === 'GET') {
        const banners = await newsStore.getBanner()
        return json(200, { banners }, noStoreHeaders())
      }
      if (event.httpMethod === 'PUT') {
        const body = await readJsonBody<HomeBannersInput>(event.body)
        const error = validateBannersInput(body)
        if (error) return json(400, { error }, noStoreHeaders())
        const banners = await newsStore.setBanner(body)
        return json(200, { banners }, noStoreHeaders())
      }
      return json(405, { error: 'Method not allowed' }, noStoreHeaders())
    }

    if (action === 'gigs') {
      if (event.httpMethod === 'GET') {
        const id = event.queryStringParameters?.id
        if (id) {
          const gig = await gigStore.getById(id)
          if (!gig) return json(404, { error: 'Gig not found' }, noStoreHeaders())
          return json(200, { gig }, noStoreHeaders())
        }
        const state = await gigStore.list()
        return json(200, state, noStoreHeaders())
      }
      if (event.httpMethod === 'POST') {
        const body = await readJsonBody<GigInput>(event.body)
        const error = validateGigInput(body)
        if (error) return json(400, { error }, noStoreHeaders())
        try {
          const gig = await gigStore.create(body)
          return json(201, { gig }, noStoreHeaders())
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Create failed'
          const status = message.includes('already exists') ? 409 : 500
          return json(status, { error: message }, noStoreHeaders())
        }
      }
      if (event.httpMethod === 'PUT') {
        const id = event.queryStringParameters?.id
        if (!id) return json(400, { error: 'Missing id' }, noStoreHeaders())
        const body = await readJsonBody<GigInput>(event.body)
        const error = validateGigInput(body)
        if (error) return json(400, { error }, noStoreHeaders())
        try {
          const gig = await gigStore.update(id, body)
          return json(200, { gig }, noStoreHeaders())
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Update failed'
          const status = message.includes('not found')
            ? 404
            : message.includes('already exists')
              ? 409
              : 500
          return json(status, { error: message }, noStoreHeaders())
        }
      }
      if (event.httpMethod === 'DELETE') {
        const id = event.queryStringParameters?.id
        if (!id) return json(400, { error: 'Missing id' }, noStoreHeaders())
        try {
          await gigStore.remove(id)
          return json(200, { ok: true }, noStoreHeaders())
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Delete failed'
          const status = message.includes('not found') ? 404 : 500
          return json(status, { error: message }, noStoreHeaders())
        }
      }
      return json(405, { error: 'Method not allowed' }, noStoreHeaders())
    }

    if (action === 'gig-image' && event.httpMethod === 'POST') {
      const body = await readJsonBody<GigImageUpload>(event.body)
      if (!body.dataBase64?.trim()) {
        return json(400, { error: 'Image data is required' }, noStoreHeaders())
      }
      try {
        const uploaded = await gigStore.uploadImage(body)
        return json(201, uploaded, noStoreHeaders())
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Upload failed'
        return json(400, { error: message }, noStoreHeaders())
      }
    }

    if (event.httpMethod === 'GET') {
      const id = event.queryStringParameters?.id
      if (id) {
        const post = await newsStore.getById(id)
        if (!post) return json(404, { error: 'Post not found' }, noStoreHeaders())
        return json(200, { post }, noStoreHeaders())
      }
      const posts = await newsStore.listAll()
      return json(200, { posts }, noStoreHeaders())
    }

    if (event.httpMethod === 'POST') {
      const body = await readJsonBody<NewsPostInput>(event.body)
      const error = validateInput(body)
      if (error) return json(400, { error }, noStoreHeaders())
      try {
        const post = await newsStore.create(body)
        return json(201, { post }, noStoreHeaders())
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Create failed'
        const status = message.includes('slug') ? 409 : 500
        return json(status, { error: message }, noStoreHeaders())
      }
    }

    if (event.httpMethod === 'PUT') {
      const id = event.queryStringParameters?.id
      if (!id) return json(400, { error: 'Missing id' }, noStoreHeaders())
      const body = await readJsonBody<NewsPostInput>(event.body)
      const error = validateInput(body)
      if (error) return json(400, { error }, noStoreHeaders())
      try {
        const post = await newsStore.update(id, body)
        return json(200, { post }, noStoreHeaders())
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Update failed'
        const status = message.includes('not found')
          ? 404
          : message.includes('slug')
            ? 409
            : 500
        return json(status, { error: message }, noStoreHeaders())
      }
    }

    if (event.httpMethod === 'DELETE') {
      const id = event.queryStringParameters?.id
      if (!id) return json(400, { error: 'Missing id' }, noStoreHeaders())
      try {
        await newsStore.remove(id)
        return json(200, { ok: true }, noStoreHeaders())
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Delete failed'
        const status = message.includes('not found') ? 404 : 500
        return json(status, { error: message }, noStoreHeaders())
      }
    }

    return json(405, { error: 'Method not allowed' }, noStoreHeaders())
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Server error'
    return json(500, { error: message }, noStoreHeaders())
  }
}
