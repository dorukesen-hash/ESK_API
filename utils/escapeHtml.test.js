const test = require('node:test')
const assert = require('node:assert/strict')
const escapeHtml = require('./escapeHtml')

test('escapes HTML special characters', () => {
  assert.equal(
    escapeHtml(`<img src=x onerror="a('b')">&`),
    '&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;'
  )
})

test('null/undefined become empty text, numbers become text', () => {
  assert.equal(escapeHtml(null), '')
  assert.equal(escapeHtml(undefined), '')
  assert.equal(escapeHtml(42), '42')
})
