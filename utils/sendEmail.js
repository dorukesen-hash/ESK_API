// 3rd party
const fs = require('fs')
const path = require('path')
const nodemailer = require('nodemailer')
const handlebars = require('handlebars')

const sendEmail = async (options) => {
    const orderSuccess = path.join(
        __dirname,
        './emailTemplates/orderSuccess.html'
    )
    const resetPasswordPath = path.join(
        __dirname,
        './emailTemplates/resetPasswordTemplate.html'
    )
    const claimReceivedPath = path.join(
        __dirname,
        './emailTemplates/claimReceived.html'
    )
    const verifyEmailPath = path.join(
        __dirname,
        './emailTemplates/verifyEmailTemplate.html'
    )
    let filePath
    const findPath = () => {
        if (options.subject === 'ESK Packaging - Order Success') {
            filePath = orderSuccess
        } else if (options.subject === 'Reset Password') {
            filePath = resetPasswordPath
        } else if (options.subject === 'Verify your email') {
            filePath = verifyEmailPath
        } else if (options.subject === 'New Customer Claim Received' || options.subject === 'ESK Packaging - Claim Received') {
            filePath = claimReceivedPath
        }

        return filePath
    }
    // A subject with no template (e.g. an internal alert) goes out as plain text.
    const templatePath = findPath()
    const replacements = {
        username: options.username,
        orderNumber: options.orderNumber,
        subtotal: options.subtotal,
        items: options.items,
        price: options.price,
        shipping: options.shipping,
        resetURL: options.resetURL,
        claim: options.claim || null,
        customer: options.customer || null,
    }
    const htmlToSend = templatePath
        ? handlebars.compile(fs.readFileSync(templatePath, 'utf-8').toString())(replacements)
        : undefined

    const transporter = nodemailer.createTransport({
        host: process.env.SMPT_HOST,
        port: process.env.SMPT_PORT,
        auth: {
            user: process.env.SMPT_MAIL, // generated ethereal user
            pass: process.env.SMPT_PASSWORD, // generated ethereal password
        },
    })

    const mailOptions = {
        from: process.env.SMPT_MAIL,
        to: options.email,
        bcc: options.bcc,
        subject: options.subject,
        text: options.message,
        html: htmlToSend,
        attachments: [
            {
                filename: 'ESK_icon.png',
                path: path.join(
                    __dirname.replace('utils', 'public/images/ESK_icon.png')
                ),
                cid: 'logo', //same cid value as in the html img src
            },
        ],
    }
    // sendMail's callback form resolved this whole function immediately,
    // before the SMTP transaction (or any connection failure) actually
    // completed - callers awaiting sendEmail() saw a resolved promise and
    // reported success regardless of what really happened, and a real SMTP
    // error only ever reached the server console, never the caller. Using
    // the promise form (no callback) makes this function actually wait for
    // and propagate the real result.
    const info = await transporter.sendMail(mailOptions)
    console.log('Email sent: ' + info.response)
}

module.exports = sendEmail
