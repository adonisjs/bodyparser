/*
 * @adonisjs/bodyparser
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import supertest from 'supertest'
import { test } from '@japa/runner'
import { createServer } from 'node:http'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { parseText } from '../../src/parsers/text.js'

test.group('Raw parser', () => {
  test('survive a late gzip error in all parsers', ({ assert }) => {
    for (const parser of ['text', 'json', 'form']) {
      const result = spawnSync(
        process.execPath,
        [
          '--import=ts-node-maintained/register/esm',
          fileURLToPath(new URL('./late_inflate_error.mjs', import.meta.url)),
          parser,
        ],
        { encoding: 'utf8', timeout: 5000 }
      )

      assert.equal(result.status, 0, `${parser}: ${result.stderr || result.error?.message}`)
    }
  })

  test('inflate request body', async ({ assert }) => {
    const server = createServer(async (req, res) => {
      const body = await parseText(req, {})
      res.writeHead(200)
      res.end(body)
    })

    const { text } = await supertest(server).post('/').send('Hello World!').expect(200)
    assert.equal(text, 'Hello World!')
  })

  test('fail with 415 when content encoding is invalid', async ({ assert }) => {
    const server = createServer(async (req, res) => {
      try {
        const body = await parseText(req, {})
        res.writeHead(200)
        res.end(body)
      } catch (error) {
        res.writeHead(error.status)
        res.end(error.message)
      }
    })

    const { text } = await supertest(server)
      .post('/')
      .set('content-encoding', 'invalid')
      .send('Hello World!')
      .expect(415)

    assert.equal(text, 'Unsupported Content-Encoding: invalid')
  })
})
