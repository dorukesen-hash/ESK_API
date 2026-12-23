const test = require('node:test')
const assert = require('node:assert/strict')
const nodemailer = require('nodemailer')
const sendEmail = require('./sendEmail')

test('a subject with no template is sent as plain text instead of throwing', async () => {
    const mails = []
    const realCreate = nodemailer.createTransport
    nodemailer.createTransport = () => ({ sendMail: async (mail) => { mails.push(mail); return { response: 'ok' } } })
    try {
        await sendEmail({ email: 'ops@example.invalid', subject: 'Payment amount mismatch - order 1', message: 'details' })
    } finally {
        nodemailer.createTransport = realCreate
    }
    assert.equal(mails.length, 1)
    assert.equal(mails[0].text, 'details')
    assert.equal(mails[0].html, undefined)
})
