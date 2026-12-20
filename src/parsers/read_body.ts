/*
 * @adonisjs/bodyparser
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import raw from 'raw-body'
import inflate from 'inflation'
import type { IncomingMessage } from 'node:http'
import type { Readable } from 'node:stream'

type RawBodyOptions = raw.Options & { encoding: raw.Encoding }

async function readCompressedBody(req: IncomingMessage, stream: Readable, options: RawBodyOptions) {
  try {
    return await raw(stream, options)
  } finally {
    req.unpipe(stream as Readable & NodeJS.WritableStream)
    stream.destroy()
    req.resume()
  }
}

export function readBody(req: IncomingMessage, options: RawBodyOptions) {
  const stream = inflate(req)
  if (stream === req) return raw(stream, options)

  // Keep an error listener through the gap between raw-body finishing and stream cleanup.
  stream.on('error', () => {})
  return readCompressedBody(req, stream, options)
}
