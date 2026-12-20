/*
 * @adonisjs/bodyparser
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { createServer } from 'node:http'
import supertest from 'supertest'
import { test } from '@japa/runner'
import {
  RequestFactory,
  ResponseFactory,
  HttpContextFactory,
} from '@adonisjs/http-server/factories'
import { Multipart } from '../src/multipart/main.js'

test.group('Multipart file metadata', () => {
  test('reject a field that descends into an uploaded file', async () => {
    const server = createServer(async (req, res) => {
      const request = new RequestFactory().merge({ req, res }).create()
      const response = new ResponseFactory().merge({ req, res }).create()
      const ctx = new HttpContextFactory().merge({ request, response }).create()
      const multipart = new Multipart(ctx, { maxFields: 100 }, { mergeFieldsAndFiles: true })

      multipart.onFile('*', { deferValidations: true }, async (part, report) => {
        for await (const chunk of part) {
          await report(chunk)
        }
      })

      try {
        await multipart.process()
        res.writeHead(200).end('parsed')
      } catch (error) {
        const exception = error as { status?: number; code?: string }
        res.writeHead(exception.status || 500).end(exception.code)
      }
    })

    await supertest(server)
      .post('/')
      .attach('file', Buffer.from('x'), 'payload.exe')
      .field('file[allowedExtensions]', 'exe')
      .expect(400, 'E_INVALID_MULTIPART_REQUEST')
    await supertest(server)
      .post('/')
      .attach('file', Buffer.from('x'), 'payload.exe')
      .field('description', 'ordinary field')
      .expect(200, 'parsed')
  })
})
