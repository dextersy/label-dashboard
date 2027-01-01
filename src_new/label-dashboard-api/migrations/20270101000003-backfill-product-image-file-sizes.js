'use strict';

require('dotenv').config();

const { S3Client, HeadObjectCommand } = require('@aws-sdk/client-s3');

/**
 * Fills in product_image.file_size from S3. Safe to run again: only rows without a size are read.
 * Images hosted by a WooCommerce store are not in our bucket, so they keep a NULL size.
 * Images missing from S3 are set to 0 and logged.
 *
 * @type {import('sequelize-cli').Migration}
 */
module.exports = {
  async up(queryInterface) {
    const rows = await queryInterface.sequelize.query(
      'SELECT id, path FROM product_image WHERE file_size IS NULL',
      { type: queryInterface.sequelize.QueryTypes.SELECT }
    );

    // Uploaded and imported images are always stored as products/{brandId}/{productId}/{uuid}.{ext}
    const stored = rows
      .map(row => ({ id: row.id, key: (row.path || '').match(/products\/\d+\/\d+\/[0-9a-f-]{36}\.\w+$/i)?.[0] }))
      .filter(row => row.key);
    console.log(`[backfill-product-image-sizes] ${stored.length} image(s) to check, ${rows.length - stored.length} hosted elsewhere`);
    if (stored.length === 0) return;

    const missingVars = ['S3_BUCKET', 'S3_REGION', 'S3_ACCESS_KEY', 'S3_SECRET_KEY'].filter(v => !process.env[v]);
    if (missingVars.length > 0) {
      throw new Error(`[backfill-product-image-sizes] Missing required environment variables: ${missingVars.join(', ')}`);
    }

    const s3Config = {
      region: process.env.S3_REGION,
      credentials: {
        accessKeyId: process.env.S3_ACCESS_KEY,
        secretAccessKey: process.env.S3_SECRET_KEY,
      },
    };
    if (process.env.S3_ENDPOINT) {
      s3Config.endpoint = process.env.S3_ENDPOINT;
      s3Config.forcePathStyle = true;
    }
    const s3 = new S3Client(s3Config);

    for (const { id, key } of stored) {
      let size = 0;
      try {
        const res = await s3.send(new HeadObjectCommand({ Bucket: process.env.S3_BUCKET, Key: key }));
        size = res.ContentLength ?? 0;
      } catch (err) {
        if (err.name !== 'NotFound' && err.$metadata?.httpStatusCode !== 404) throw err;
        console.warn(`[backfill-product-image-sizes] Not found in S3: id=${id} key=${key}`);
      }
      await queryInterface.sequelize.query(
        'UPDATE product_image SET file_size = :size WHERE id = :id',
        { replacements: { size, id } }
      );
    }
  },

  async down() {
    // Nothing to undo: the sizes are removed with the column
  },
};
