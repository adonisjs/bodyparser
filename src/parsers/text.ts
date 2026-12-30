/*
 * @adonisjs/bodyparser
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import inflate from 'inflation'
import { Exception } from '@poppinss/utils/exception'
import type { IncomingMessage } from 'node:http'
import type { Readable } from 'node:stream'
import raw, { type Encoding, type Options as RawBodyOptions } from 'raw-body'

import { type BodyParserRawConfig, type ContentEncoding } from '../types.ts'

const SUPPORTED_CONTENT_ENCODINGS = new Set<ContentEncoding>(['gzip', 'deflate', 'br'])
export const DEFAULT_CONTENT_ENCODINGS: readonly ContentEncoding[] = ['gzip', 'deflate']

async function readCompressedBody(
  req: IncomingMessage,
  stream: Readable,
  options: RawBodyOptions & { encoding: Encoding }
) {
  try {
    return await raw(stream, options)
  } finally {
    req.unpipe(stream as Readable & NodeJS.WritableStream)
    stream.destroy()
    req.resume()
  }
}

/**
 * Prepares parser options for raw text body parsing by applying defaults
 * for encoding and size limits.
 *
 * @param options - Raw body parser configuration
 */
export function prepareTextParserOptions(options: Partial<BodyParserRawConfig>): RawBodyOptions & {
  encoding: Encoding
  contentEncodings: ReadonlySet<ContentEncoding>
} {
  return {
    encoding: options.encoding ?? 'utf8',
    limit: options.limit ?? '56kb',
    contentEncodings: new Set(
      (options.contentEncodings ?? DEFAULT_CONTENT_ENCODINGS).filter((encoding) =>
        SUPPORTED_CONTENT_ENCODINGS.has(encoding)
      )
    ),
  }
}

/**
 * Parses and inflates the raw request body as text. Automatically handles
 * allowed compressed request bodies (gzip and deflate by default).
 *
 * @param req - The incoming HTTP request
 * @param options - Parser options including encoding and size limits
 */
export async function parseText(
  req: IncomingMessage,
  options: ReturnType<typeof prepareTextParserOptions>
) {
  /**
   * Mimicing behavior of
   * https://github.com/poppinss/co-body/blob/master/lib/text.js#L30
   */
  const contentLength = req.headers['content-length']
  const encoding = req.headers['content-encoding'] || 'identity'
  if (encoding !== 'identity' && !options.contentEncodings.has(encoding as ContentEncoding)) {
    throw new Exception(`Unsupported Content-Encoding: ${encoding}`, {
      status: 415,
      code: 'E_ENCODING_UNSUPPORTED',
    })
  }

  if (contentLength && encoding === 'identity') {
    options = { ...options, length: ~~contentLength }
  }

  const stream = inflate(req)
  if (stream === req) return raw(stream, options)

  // Keep an error listener through the gap between raw-body finishing and stream cleanup.
  stream.on('error', () => {})
  return readCompressedBody(req, stream, options)
}
