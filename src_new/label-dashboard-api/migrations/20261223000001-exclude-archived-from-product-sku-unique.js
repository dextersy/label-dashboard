'use strict';

/** Archived products are hidden and uneditable, so they must not reserve their SKU. */
/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.sequelize.query('DROP INDEX IF EXISTS product_brand_sku_unique', { transaction });
      await queryInterface.sequelize.query(
        `CREATE UNIQUE INDEX product_brand_sku_unique ON product (brand_id, sku)
         WHERE sku IS NOT NULL AND status <> 'archived'`,
        { transaction }
      );
    });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.sequelize.query('DROP INDEX IF EXISTS product_brand_sku_unique', { transaction });
      // The old index covers archived rows too, so clear archived SKUs that have since been reused.
      await queryInterface.sequelize.query(
        `UPDATE product p SET sku = NULL
         WHERE p.status = 'archived' AND p.sku IS NOT NULL AND EXISTS (
           SELECT 1 FROM product o
           WHERE o.brand_id = p.brand_id AND o.sku = p.sku AND o.id <> p.id
             AND (o.status <> 'archived' OR o.id > p.id)
         )`,
        { transaction }
      );
      await queryInterface.sequelize.query(
        'CREATE UNIQUE INDEX product_brand_sku_unique ON product (brand_id, sku) WHERE sku IS NOT NULL',
        { transaction }
      );
    });
  },
};
