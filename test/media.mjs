// Media is the part of a fetch that is not text: words inside a picture, a
// picture the model should look at, and a video that belongs to another lane.
// These tests pin the three rules that are easy to get subtly wrong — which
// URLs count as a video, where the OCR section ends, and how a PNG's size is
// read — without spawning a runtime.
import assert from 'node:assert/strict'

import { harvestVideos, pngSize, splitImageText, videoOf } from '../lib/media.js'

let passed = 0
const failures = []

function check(name, fn) {
  try {
    fn()
    passed += 1
    process.stdout.write(`  ok  ${name}\n`)
  } catch (error) {
    failures.push({ name, error })
    process.stdout.write(`  FAIL ${name}\n        ${error.message}\n`)
  }
}

// --------------------------------------------------------------- videoOf

check('a watch URL is a video, and its tracking query is dropped', () => {
  const video = videoOf('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s&list=PL123')
  assert.equal(video?.url, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ')
  assert.equal(video?.kind, 'youtube')
})

check('a youtu.be short link becomes the canonical watch URL', () => {
  assert.equal(videoOf('https://youtu.be/dQw4w9WgXcQ?si=abc')?.url, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ')
})

check('shorts and embeds resolve to the same video', () => {
  assert.equal(videoOf('https://www.youtube.com/shorts/abc123')?.url, 'https://www.youtube.com/watch?v=abc123')
  assert.equal(videoOf('https://www.youtube.com/embed/abc123')?.url, 'https://www.youtube.com/watch?v=abc123')
})

check('a channel page is not a video', () => {
  assert.equal(videoOf('https://www.youtube.com/@dondai44423'), undefined)
  assert.equal(videoOf('https://www.youtube.com/'), undefined)
})

check('a non-video host is not a video', () => {
  assert.equal(videoOf('https://example.com/watch?v=abc'), undefined)
  assert.equal(videoOf('not a url'), undefined)
  assert.equal(videoOf('ftp://youtube.com/watch?v=abc'), undefined)
})

check('vimeo keeps its numeric id and drops the query', () => {
  assert.equal(videoOf('https://vimeo.com/123456789?share=copy')?.url, 'https://vimeo.com/123456789')
  assert.equal(videoOf('https://vimeo.com/channels/staffpicks'), undefined)
})

// ---------------------------------------------------------- harvestVideos

check('links and bare URLs are harvested once each, label kept as the title', () => {
  const text = [
    'Watch [the talk](https://www.youtube.com/watch?v=abc123) first.',
    'Then https://youtu.be/abc123?t=10 and https://vimeo.com/555.',
  ].join('\n')
  const { videos, pageIsVideo } = harvestVideos(text, 'https://example.com/post')
  assert.equal(videos.length, 2)
  assert.equal(videos[0].url, 'https://www.youtube.com/watch?v=abc123')
  assert.equal(videos[0].title, 'the talk')
  assert.equal(videos[1].url, 'https://vimeo.com/555')
  assert.equal(pageIsVideo, false)
})

check('a video page reports itself even when its body links nothing', () => {
  const { videos, pageIsVideo } = harvestVideos('no links here', 'https://www.youtube.com/watch?v=zzz')
  assert.equal(pageIsVideo, true)
  assert.equal(videos.length, 1)
  assert.equal(videos[0].url, 'https://www.youtube.com/watch?v=zzz')
})

check('the harvest is capped so a listing page cannot flood the ledger', () => {
  const text = Array.from({ length: 20 }, (_, index) => `https://youtu.be/id${index}`).join(' ')
  assert.equal(harvestVideos(text, 'https://example.com').videos.length, 8)
})

check('a page with no video says so with an empty list', () => {
  const { videos, pageIsVideo } = harvestVideos('plain prose, one [link](https://example.com/x)', 'https://example.com')
  assert.deepEqual(videos, [])
  assert.equal(pageIsVideo, false)
})

// ---------------------------------------------------------- splitImageText

const WITH_OCR = [
  '# Search engine',
  '',
  'Body prose that belongs to the page.',
  '',
  '## image text (OCR)',
  '- https://thumb.example/a.png: Google',
  '- https://thumb.example/b.svg: [no text detected]',
].join('\n')

check('the OCR section is cut out and its bullets become entries', () => {
  const { content, imageText } = splitImageText(WITH_OCR)
  assert.equal(content, '# Search engine\n\nBody prose that belongs to the page.')
  assert.equal(imageText?.entries.length, 2)
  assert.equal(imageText?.entries[0].url, 'https://thumb.example/a.png')
  assert.equal(imageText?.entries[0].text, 'Google')
  assert.equal(imageText?.entries[1].text, '[no text detected]')
})

check('a page without the section is returned untouched', () => {
  const { content, imageText } = splitImageText('just prose')
  assert.equal(content, 'just prose')
  assert.equal(imageText, undefined)
})

check('a colon inside the OCR text does not split the entry early', () => {
  const { imageText } = splitImageText('## image text (OCR)\n- https://x.example/i.png: Price: 12 EUR')
  assert.equal(imageText?.entries[0].url, 'https://x.example/i.png')
  assert.equal(imageText?.entries[0].text, 'Price: 12 EUR')
})

check('prose after the section is not mistaken for an entry', () => {
  const { imageText } = splitImageText('## image text (OCR)\n- https://x.example/i.png: hi\n\nA closing paragraph.')
  assert.equal(imageText?.entries.length, 1)
})

// The runtime writes two bullet shapes, and which one you get depends on the
// page: an image with alt text leads with the alt text and puts the address in
// parentheses, one without leads with the address. A parser that knows only the
// second shape silently drops every captioned image — which is most of them.
check('a captioned image keeps its alt text and its address', () => {
  const { imageText } = splitImageText('## image text (OCR)\n- A red bicycle leaning on a wall (https://x.example/bike.png): BIKE 12')
  assert.equal(imageText?.entries.length, 1)
  assert.equal(imageText?.entries[0].url, 'https://x.example/bike.png')
  assert.equal(imageText?.entries[0].alt, 'A red bicycle leaning on a wall')
  assert.equal(imageText?.entries[0].text, 'BIKE 12')
})

check('alt text may contain parentheses without eating the address', () => {
  const { imageText } = splitImageText('## image text (OCR)\n- Chart (2024 revision) of prices (https://x.example/c.png): 12 34')
  assert.equal(imageText?.entries[0].url, 'https://x.example/c.png')
  assert.equal(imageText?.entries[0].alt, 'Chart (2024 revision) of prices')
  assert.equal(imageText?.entries[0].text, '12 34')
})

check('both bullet shapes in one section are both kept', () => {
  const { imageText } = splitImageText([
    '## image text (OCR)',
    '- Captioned (https://x.example/a.png): one',
    '- https://x.example/b.png: two',
  ].join('\n'))
  assert.equal(imageText?.entries.length, 2)
  assert.equal(imageText?.entries[0].alt, 'Captioned')
  assert.equal(imageText?.entries[1].alt, '')
  assert.equal(imageText?.entries[1].text, 'two')
})

// ----------------------------------------------------------------- pngSize

check('a real PNG header yields its dimensions', () => {
  const buffer = Buffer.alloc(33)
  Buffer.from('89504e470d0a1a0a', 'hex').copy(buffer, 0)
  buffer.writeUInt32BE(13, 8)
  buffer.write('IHDR', 12, 'ascii')
  buffer.writeUInt32BE(1264, 16)
  buffer.writeUInt32BE(649, 20)
  assert.deepEqual(pngSize(buffer), { width: 1264, height: 649 })
})

check('a non-PNG or a truncated buffer yields nothing', () => {
  assert.equal(pngSize(Buffer.from('GIF89a')), undefined)
  assert.equal(pngSize(Buffer.alloc(8)), undefined)
  assert.equal(pngSize(undefined), undefined)
})

process.stdout.write(`\nmedia: ${passed} passed, ${failures.length} failed\n`)
if (failures.length > 0) process.exitCode = 1
