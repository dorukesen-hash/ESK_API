const axios = require('axios')
const { getUpsBaseUrl } = require('./upsBaseUrl')

// signal: the caller's deadline, so a hanging token request cannot stall a quote.
async function getUpsToken(signal) {
    const auth = Buffer.from(`${process.env.UPS_CLIENT_ID}:${process.env.UPS_CLIENT_SECRET}`).toString('base64')

    try {
        const response = await axios.post(
            `${getUpsBaseUrl()}/security/v1/oauth/token`,
            'grant_type=client_credentials',
            {
                headers: {
                    Authorization: `Basic ${auth}`,
                    'Content-Type': 'application/x-www-form-urlencoded'
                },
                signal
            }
        )

        return response.data.access_token
    } catch (err) {
        console.error('UPS token error:', err.response?.data || err.message)
        throw new Error('UPS authentication failed')
    }
}

module.exports = getUpsToken