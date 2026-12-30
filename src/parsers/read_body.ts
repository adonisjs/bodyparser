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
import { Exception } from '@poppinss/utils'
import type { IncomingMessage } from 'node:http'
import type { Readable } from 'node:stream'
import type { ContentEncoding } from '../types.js'

const SUPPORTED_CONTENT_ENCODINGS = new Set<ContentEncoding>(['gzip', 'deflate', 'br'])
export const DEFAULT_CONTENT_ENCODINGS: readonly ContentEncoding[] = ['gzip', 'deflate']

type RawBodyOptions = raw.Options & {
  encoding: raw.Encoding
  contentEncodings?: readonly ContentEncoding[]
}

async function readCompressedBody(req: IncomingMessage, stream: Readable, options: RawBodyOptions) {
  try {
    return await raw(stream, options)
  } finally {
    req.unpipe(stream as Readable & NodeJS.WritableStream)
    stream.destroy()
    req.resume()
  }
}

export async function readBody(req: IncomingMessage, options: RawBodyOptions) {
  const encoding = req.headers['content-encoding'] || 'identity'
  const allowedEncodings = options.contentEncodings ?? DEFAULT_CONTENT_ENCODINGS
  if (
    encoding !== 'identity' &&
    !(
      SUPPORTED_CONTENT_ENCODINGS.has(encoding as ContentEncoding) &&
      allowedEncodings.includes(encoding as ContentEncoding)
    )
  ) {
    throw new Exception(`Unsupported Content-Encoding: ${encoding}`, {
      status: 415,
      code: 'E_ENCODING_UNSUPPORTED',
    })
  }

  const stream = inflate(req)
  if (stream === req) return raw(stream, options)

  // Keep an error listener through the gap between raw-body finishing and stream cleanup.
  stream.on('error', () => {})
  return readCompressedBody(req, stream, options)
}
