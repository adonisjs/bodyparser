import { PassThrough } from 'node:stream'
import { gzipSync } from 'node:zlib'
import { parseText } from '../../src/parsers/text.js'
import { parseJSON } from '../../src/parsers/json.js'
import { parseForm } from '../../src/parsers/form.js'

const parser = { text: parseText, json: parseJSON, form: parseForm }[process.argv[2]]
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

const parsing = parser(request, { length: undefined })
const first = Buffer.concat([gzipSync('{}'), Buffer.from([0])])
request.write(first)
await parsing

request.end('xx')
await drained
if (!Buffer.concat(copied).equals(Buffer.concat([first, Buffer.from('xx')]))) {
  throw new Error('Another request consumer lost data')
}
await new Promise((resolve) => setTimeout(resolve, 50))

const invalidRequest = new PassThrough()
invalidRequest.headers = { 'content-encoding': 'gzip' }
const invalidParsing = parser(invalidRequest, { length: undefined })
invalidRequest.end('invalid')
try {
  await invalidParsing
  throw new Error('Invalid gzip body was accepted')
} catch (error) {
  if (error.code !== 'Z_DATA_ERROR') throw error
}
