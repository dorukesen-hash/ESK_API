const test = require('node:test')
const assert = require('node:assert/strict')
const jwt = require('jsonwebtoken')

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret'
const { createVerificationToken, readVerificationToken } = require('./emailVerification')

const user = { id: 7, email: 'jane@example.com' }

test('a verification token round-trips to the user it was made for', () => {
    assert.deepEqual(readVerificationToken(createVerificationToken(user)), user)
})

test('garbage and tampered tokens read as null', () => {
    assert.equal(readVerificationToken('nope'), null)
    assert.equal(readVerificationToken(createVerificationToken(user) + 'x'), null)
})

test('a verification token is not a valid access token, and the reverse', () => {
    assert.throws(() => jwt.verify(createVerificationToken(user), process.env.JWT_SECRET))
    assert.equal(readVerificationToken(jwt.sign(user, process.env.JWT_SECRET)), null)
})
