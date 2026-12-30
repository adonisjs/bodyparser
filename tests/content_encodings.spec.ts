/*
 * @adonisjs/bodyparser
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { test } from '@japa/runner'
import supertest from 'supertest'
import { Socket } from 'node:net'
import { createServer, IncomingMessage } from 'node:http'
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib'
import { RequestFactory, HttpContextFactory } from '@adonisjs/http-server/factories'

import { defineConfig } from '../src/define_config.ts'
import { BodyParserMiddleware } from '../src/bodyparser_middleware.ts'
import { BodyParserMiddlewareFactory } from '../factories/middleware_factory.ts'
import { parseText, prepareTextParserOptions } from '../src/parsers/text.ts'
import { prepareJSONParserOptions } from '../src/parsers/json.ts'
import { prepareFormParserOptions } from '../src/parsers/form.ts'

const bodies: {
  parser: 'json' | 'form' | 'raw'
  type: string
  body: string
  parsed: Record<string, any>
  oversized: string
}[] = [
  {
    parser: 'json',
    type: 'application/json',
    body: '{"name":"Ada"}',
    parsed: { name: 'Ada' },
    oversized: JSON.stringify({ name: 'a'.repeat(500) }),
  },
  {
    parser: 'form',
    type: 'application/x-www-form-urlencoded',
    body: 'name=Ada',
    parsed: { name: 'Ada' },
    oversized: `name=${'a'.repeat(500)}`,
  },
  {
    parser: 'raw',
    type: 'text/plain',
    body: 'Hello World!',
    parsed: {},
    oversized: 'a'.repeat(500),
  },
]

test.group('Content-Encoding allowlist', () => {
  test('default contentEncodings to gzip and deflate in config and prepared options', ({
    assert,
  }) => {
    const config = defineConfig({})
    assert.deepEqual(config.json.contentEncodings, ['gzip', 'deflate'])
    assert.deepEqual(config.form.contentEncodings, ['gzip', 'deflate'])
    assert.deepEqual(config.raw.contentEncodings, ['gzip', 'deflate'])

    assert.deepEqual([...prepareTextParserOptions({}).contentEncodings], ['gzip', 'deflate'])
    assert.deepEqual([...prepareJSONParserOptions({}).contentEncodings], ['gzip', 'deflate'])
    assert.deepEqual([...prepareFormParserOptions({}).contentEncodings], ['gzip', 'deflate'])
  })

  test('reject disallowed encoding asynchronously before consuming the request body', async ({
    assert,
  }) => {
    const req = new IncomingMessage(new Socket())
    req.headers['content-encoding'] = 'br'

    try {
      const parsing = parseText(req, prepareTextParserOptions({}))
      let caughtError: any
      try {
        await parsing
      } catch (error) {
        caughtError = error
      }

      assert.isDefined(caughtError)
      assert.equal(caughtError.message, 'Unsupported Content-Encoding: br')
      assert.equal(caughtError.status, 415)
      assert.equal(caughtError.code, 'E_ENCODING_UNSUPPORTED')
      assert.isNull(req.readableFlowing)
    } finally {
      req.destroy()
    }
  })

  test('reject Brotli by default for {parser}')
    .with(bodies)
    .run(async ({ assert }, { type, body }) => {
      const middleware = new BodyParserMiddleware(defineConfig({}))
      const server = createServer(async (req, res) => {
        const request = new RequestFactory().merge({ req, res }).create()
        const ctx = new HttpContextFactory().merge({ request }).create()
        try {
          await middleware.handle(ctx, async () => res.end('accepted'))
        } catch (error: any) {
          res.writeHead(error.status || 500).end(error.code || error.message)
        }
      })

      const response = await supertest(server)
        .post('/')
        .set('content-type', type)
        .set('content-encoding', 'br')
        .serialize((data) => data)
        .send(brotliCompressSync(body))
        .expect(415)

      assert.equal(response.text, 'E_ENCODING_UNSUPPORTED')
    })

  test('reject all compressed encodings when contentEncodings is empty while keeping identity', async ({
    assert,
  }) => {
    const middleware = new BodyParserMiddleware(
      defineConfig({
        json: { contentEncodings: [] },
      })
    )
    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request }).create()
      try {
        await middleware.handle(ctx, async () => {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ body: ctx.request.body(), raw: ctx.request.raw() }))
        })
      } catch (error: any) {
        res.writeHead(error.status || 500).end(error.code || error.message)
      }
    })

    const plainResponse = await supertest(server)
      .post('/')
      .set('content-type', 'application/json')
      .send('{"name":"Ada"}')
      .expect(200)

    assert.deepEqual(plainResponse.body, {
      body: { name: 'Ada' },
      raw: '{"name":"Ada"}',
    })

    const identityResponse = await supertest(server)
      .post('/')
      .set('content-type', 'application/json')
      .set('content-encoding', 'identity')
      .send('{"name":"Ada"}')
      .expect(200)

    assert.deepEqual(identityResponse.body, {
      body: { name: 'Ada' },
      raw: '{"name":"Ada"}',
    })

    for (const [encoding, payload] of [
      ['gzip', gzipSync('{"name":"Ada"}')],
      ['deflate', deflateSync('{"name":"Ada"}')],
      ['br', brotliCompressSync('{"name":"Ada"}')],
    ] as const) {
      const response = await supertest(server)
        .post('/')
        .set('content-type', 'application/json')
        .set('content-encoding', encoding)
        .serialize((data) => data)
        .send(payload)
        .expect(415)

      assert.equal(response.text, 'E_ENCODING_UNSUPPORTED')
    }
  })

  test(
    'reject unsupported content encoding {encoding} uniformly with 415 (br enabled: {brEnabled})'
  )
    .with([
      { encoding: 'BR', brEnabled: false },
      { encoding: 'BR', brEnabled: true },
      { encoding: 'gzip, br', brEnabled: false },
      { encoding: 'gzip, br', brEnabled: true },
      { encoding: 'zstd', brEnabled: false },
      { encoding: 'zstd', brEnabled: true },
      { encoding: 'invalid', brEnabled: false },
      { encoding: 'invalid', brEnabled: true },
    ])
    .run(async ({ assert }, { encoding, brEnabled }) => {
      const middleware = new BodyParserMiddleware(
        defineConfig({
          json: {
            contentEncodings: brEnabled ? ['gzip', 'deflate', 'br'] : ['gzip', 'deflate'],
          },
        })
      )
      const server = createServer(async (req, res) => {
        const request = new RequestFactory().merge({ req, res }).create()
        const ctx = new HttpContextFactory().merge({ request }).create()
        try {
          await middleware.handle(ctx, async () => res.end('accepted'))
        } catch (error: any) {
          res.writeHead(error.status || 500).end(error.code || error.message)
        }
      })

      const response = await supertest(server)
        .post('/')
        .set('content-type', 'application/json')
        .set('content-encoding', encoding)
        .serialize((data) => data)
        .send(brotliCompressSync('{"name":"Ada"}'))
        .expect(415)

      assert.equal(response.text, 'E_ENCODING_UNSUPPORTED')
    })

  test('keep Brotli disabled on other parsers when enabled for json', async ({ assert }) => {
    const middleware = new BodyParserMiddleware(
      defineConfig({
        json: { contentEncodings: ['gzip', 'deflate', 'br'] },
      })
    )
    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request }).create()
      try {
        await middleware.handle(ctx, async () => {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ body: ctx.request.body(), raw: ctx.request.raw() }))
        })
      } catch (error: any) {
        res.writeHead(error.status || 500).end(error.code || error.message)
      }
    })

    const jsonResponse = await supertest(server)
      .post('/')
      .set('content-type', 'application/json')
      .set('content-encoding', 'br')
      .serialize((data) => data)
      .send(brotliCompressSync('{"name":"Ada"}'))
      .expect(200)

    assert.deepEqual(jsonResponse.body, {
      body: { name: 'Ada' },
      raw: '{"name":"Ada"}',
    })

    const formResponse = await supertest(server)
      .post('/')
      .set('content-type', 'application/x-www-form-urlencoded')
      .set('content-encoding', 'br')
      .serialize((data) => data)
      .send(brotliCompressSync('name=Ada'))
      .expect(415)

    assert.equal(formResponse.text, 'E_ENCODING_UNSUPPORTED')

    const rawResponse = await supertest(server)
      .post('/')
      .set('content-type', 'text/plain')
      .set('content-encoding', 'br')
      .serialize((data) => data)
      .send(brotliCompressSync('Hello World!'))
      .expect(415)

    assert.equal(rawResponse.text, 'E_ENCODING_UNSUPPORTED')
  })

  test('allow Brotli explicitly for {parser} while enforcing the body limit')
    .with(bodies)
    .run(async ({ assert }, { parser, type, body, parsed, oversized }) => {
      const middleware = new BodyParserMiddleware(
        defineConfig({
          [parser]: { contentEncodings: ['gzip', 'deflate', 'br'], limit: '100b' },
        })
      )
      const server = createServer(async (req, res) => {
        const request = new RequestFactory().merge({ req, res }).create()
        const ctx = new HttpContextFactory().merge({ request }).create()
        try {
          await middleware.handle(ctx, async () => {
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ body: ctx.request.body(), raw: ctx.request.raw() }))
          })
        } catch (error: any) {
          res.writeHead(error.status || 500).end(error.code || error.message)
        }
      })

      const response = await supertest(server)
        .post('/')
        .set('content-type', type)
        .set('content-encoding', 'br')
        .serialize((data) => data)
        .send(brotliCompressSync(body))
        .expect(200)

      assert.deepEqual(response.body, { body: parsed, raw: body })

      const compressedOversized = brotliCompressSync(oversized)
      assert.isBelow(compressedOversized.length, 100)

      await supertest(server)
        .post('/')
        .set('content-type', type)
        .set('content-encoding', 'br')
        .serialize((data) => data)
        .send(compressedOversized)
        .expect(413, 'E_REQUEST_ENTITY_TOO_LARGE')
    })

  test('keep {encoding} supported by default while enforcing the body limit')
    .with([
      { encoding: 'gzip', compress: gzipSync },
      { encoding: 'deflate', compress: deflateSync },
    ])
    .run(async ({ assert }, { encoding, compress }) => {
      const middleware = new BodyParserMiddleware(defineConfig({ json: { limit: '100b' } }))
      const server = createServer(async (req, res) => {
        const request = new RequestFactory().merge({ req, res }).create()
        const ctx = new HttpContextFactory().merge({ request }).create()
        try {
          await middleware.handle(ctx, async () => {
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ body: ctx.request.body(), raw: ctx.request.raw() }))
          })
        } catch (error: any) {
          res.writeHead(error.status || 500).end(error.code || error.message)
        }
      })

      const response = await supertest(server)
        .post('/')
        .set('content-type', 'application/json')
        .set('content-encoding', encoding)
        .serialize((data) => data)
        .send(compress('{"name":"Ada"}'))
        .expect(200)

      assert.deepEqual(response.body, {
        body: { name: 'Ada' },
        raw: '{"name":"Ada"}',
      })

      const compressedOversized = compress(JSON.stringify({ name: 'a'.repeat(500) }))
      assert.isBelow(compressedOversized.length, 100)

      await supertest(server)
        .post('/')
        .set('content-type', 'application/json')
        .set('content-encoding', encoding)
        .serialize((data) => data)
        .send(compressedOversized)
        .expect(413, 'E_REQUEST_ENTITY_TOO_LARGE')
    })

  test('replace default contentEncodings arrays when merging via BodyParserMiddlewareFactory', async ({
    assert,
  }) => {
    const emptyMiddleware = new BodyParserMiddlewareFactory()
      .merge({ json: { contentEncodings: [] } })
      .create()
    const emptyServer = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request }).create()
      try {
        await emptyMiddleware.handle(ctx, async () => res.end('accepted'))
      } catch (error: any) {
        res.writeHead(error.status || 500).end(error.code || error.message)
      }
    })

    const emptyGzipResponse = await supertest(emptyServer)
      .post('/')
      .set('content-type', 'application/json')
      .set('content-encoding', 'gzip')
      .serialize((data) => data)
      .send(gzipSync('{"name":"Ada"}'))
      .expect(415)

    assert.equal(emptyGzipResponse.text, 'E_ENCODING_UNSUPPORTED')

    const brOnlyMiddleware = new BodyParserMiddlewareFactory()
      .merge({ json: { contentEncodings: ['br'] } })
      .create()
    const brOnlyServer = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request }).create()
      try {
        await brOnlyMiddleware.handle(ctx, async () => {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify(ctx.request.body()))
        })
      } catch (error: any) {
        res.writeHead(error.status || 500).end(error.code || error.message)
      }
    })

    const brResponse = await supertest(brOnlyServer)
      .post('/')
      .set('content-type', 'application/json')
      .set('content-encoding', 'br')
      .serialize((data) => data)
      .send(brotliCompressSync('{"name":"Ada"}'))
      .expect(200)

    assert.deepEqual(brResponse.body, { name: 'Ada' })

    const deflateResponse = await supertest(brOnlyServer)
      .post('/')
      .set('content-type', 'application/json')
      .set('content-encoding', 'deflate')
      .serialize((data) => data)
      .send(deflateSync('{"name":"Ada"}'))
      .expect(415)

    assert.equal(deflateResponse.text, 'E_ENCODING_UNSUPPORTED')
  })
})
