'use strict';

/**
 * Size in bytes of each product image, so that it counts towards the brand's storage limit.
 * Existing images are filled in by the next migration.
 *
 * @type {import('sequelize-cli').Migration}
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('product_image', 'file_size', {
      type: Sequelize.BIGINT,
      allowNull: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('product_image', 'file_size');
  },
};
