'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('product_image', 'is_primary', {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });

    await queryInterface.sequelize.query(`
      CREATE UNIQUE INDEX product_image_one_primary_per_product
      ON product_image (product_id)
      WHERE is_primary = true
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      DROP INDEX IF EXISTS product_image_one_primary_per_product
    `);
    await queryInterface.removeColumn('product_image', 'is_primary');
  },
};
