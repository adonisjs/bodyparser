/*
 * @adonisjs/bodyparser
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { createServer, request as httpRequest } from 'node:http'
import {
  RequestFactory,
  ResponseFactory,
  HttpContextFactory,
} from '@adonisjs/http-server/factories'
import { Multipart } from '../../src/multipart/main.js'

const server = createServer(async (req, res) => {
  const request = new RequestFactory().merge({ req, res }).create()
  const response = new ResponseFactory().merge({ req, res }).create()
  const ctx = new HttpContextFactory().merge({ request, response }).create()
  const multipart = new Multipart(ctx)

  try {
    await multipart.process()
    res.writeHead(200).end()
  } catch (error) {
    res.writeHead((error as { status?: number }).status || 500).end()
  }
})

server.listen(0, '127.0.0.1', () => {
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Expected a TCP server address')
  }

  const request = httpRequest(
    {
      host: '127.0.0.1',
      port: address.port,
      method: 'POST',
      headers: { 'content-type': 'multipart/form-data; boundary=foo' },
    },
    (response) => {
      if (response.statusCode !== 400) {
        process.exitCode = 1
      }
      response.resume()
      response.on('end', () => server.close())
    }
  )
  request.on('error', () => {
    process.exitCode = 1
    server.close()
  })
  const disposition =
    process.argv[2] === 'missing-name'
      ? 'Content-Disposition: form-data; filename="notes.txt"'
      : 'Content-Disposition: form-data; name="file"; filename=""'
  request.end(`--foo\r\n${disposition}\r\n\r\n`)
})

setTimeout(() => {
  process.exitCode = 1
  server.close()
}, 2_000).unref()
