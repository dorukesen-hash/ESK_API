const s3 = require('../utils/r2');
const path = require('path');
const {
    ListObjectsV2Command,
    PutObjectCommand,
    HeadObjectCommand,
    DeleteObjectCommand,
} = require('@aws-sdk/client-s3');

const getAllImages = async () => {
    try {
        const data = await s3.send(new ListObjectsV2Command({ Bucket: process.env.R2_BUCKET }));

        if (!data.Contents || data.Contents.length === 0) {
            console.warn('No content in server!');
            return [];
        }

        return data.Contents.map((item) => {
            return `${process.env.R2_ENDPOINT}/${process.env.R2_BUCKET}/${item.Key}`;
        });
    } catch (err) {
        console.error('R2 Error:', err);
        throw err;
    }
};

const uploadImage = async (file) => {
    const fileName = `images/${Date.now()}_${path.basename(file.originalname)}`;
    const params = {
        Bucket: process.env.R2_BUCKET,
        Key: fileName,
        Body: file.buffer,
        ContentType: file.mimetype,
        ACL: 'public-read',
    };

    try {
        await s3.send(new PutObjectCommand(params));
    } catch (err) {
        console.error('❌ Yükleme sırasında hata:', err);
        throw err;
    }
    console.log('✅ Resim başarıyla yüklendi:', fileName);
    // Same value the v2 code derived from data.Location: the object key.
    return fileName;
};

// Delete image from server
// Key must be last part of the url, like:"images/1740069288942_il_794xN.6353378249_hn6p.jpeg"
const removeImage = async (url) => {
    const params = {
        Bucket: process.env.R2_BUCKET,
        Key: url,
    };

    // not working properly, but need this to validate image with key exists in R2
    await s3.send(new HeadObjectCommand(params)).catch(() => {
        //resolve("error deleting Image from server!");
    });

    try {
        await s3.send(new DeleteObjectCommand(params));
    } catch (err) {
        console.error('Error deleting Image:', err);
        throw err;
    }
    console.log('Image removed from server:', url);
    return `Image removed from server: ${url}`;
};

const removeImages = async (urls) => {

    return Promise.all(
      urls.map(async url => {
        const key = url; // Eğer sadece filename'si gerekiyorsa `url.split('/').pop()` yapabilirsin
        const params = {
          Bucket: process.env.R2_BUCKET,
          Key: key,
        };

        try {
          await s3.send(new DeleteObjectCommand(params));
        } catch (err) {
          console.error(`Error deleting ${key} from R2:`, err);
          throw err;
        }
        console.log(`Deleted from R2: ${key}`);
      })
    );
  };


module.exports = {
    getAllImages,
    uploadImage,
    removeImage,
    removeImages
};
