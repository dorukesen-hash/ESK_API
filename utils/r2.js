const { S3Client } = require('@aws-sdk/client-s3');
require('dotenv').config();

const s3 = new S3Client({
    endpoint: process.env.R2_ENDPOINT,
    credentials: {
        accessKeyId: process.env.R2_ACCESS_ID_KEY,
        secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
    },
    region: 'auto',
    // Cloudflare's R2 guidance for SDK v3: only send/check the newer default checksums when an operation requires them.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
});

module.exports = s3;
