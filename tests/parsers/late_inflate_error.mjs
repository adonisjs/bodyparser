import { PassThrough } from 'node:stream'
import { gzipSync } from 'node:zlib'
import { parseText, prepareTextParserOptions } from '../../src/parsers/text.ts'

const request = new PassThrough()
request.headers = { 'content-encoding': 'gzip' }
const copy = new PassThrough()
const copied = []
copy.on('data', (chunk) => copied.push(chunk))
request.pipe(copy)
const drained = new Promise((resolve, reject) => {
  const timeout = setTimeout(() => reject(new Error('Request did not finish')), 1000)
  request.once('end', () => {
    clearTimeout(timeout)
    resolve()
  })
})

const parsing = parseText(request, prepareTextParserOptions({}))
const first = Buffer.concat([gzipSync('{}'), Buffer.from([0])])
request.write(first)

if ((await parsing) !== '{}') {
  throw new Error('Unexpected parsed body')
}

request.end('xx')
await drained
if (!Buffer.concat(copied).equals(Buffer.concat([first, Buffer.from('xx')]))) {
  throw new Error('Another request consumer lost data')
}
await new Promise((resolve) => setTimeout(resolve, 50))

const invalidRequest = new PassThrough()
invalidRequest.headers = { 'content-encoding': 'gzip' }
const invalidParsing = parseText(invalidRequest, prepareTextParserOptions({}))
invalidRequest.end('invalid')
try {
  await invalidParsing
  throw new Error('Invalid gzip body was accepted')
} catch (error) {
  if (error.code !== 'Z_DATA_ERROR') throw error
}
