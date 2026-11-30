'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    // Add woocommerce_id and sync_to_woocommerce to the product table
    await queryInterface.addColumn('product', 'woocommerce_id', {
      type: Sequelize.INTEGER,
      allowNull: true,
      defaultValue: null,
    });
    await queryInterface.addColumn('product', 'sync_to_woocommerce', {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    });
    // Add woocommerce_id to the product_variant table
    await queryInterface.addColumn('product_variant', 'woocommerce_id', {
      type: Sequelize.INTEGER,
      allowNull: true,
      defaultValue: null,
    });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('product', 'woocommerce_id');
    await queryInterface.removeColumn('product', 'sync_to_woocommerce');
    await queryInterface.removeColumn('product_variant', 'woocommerce_id');
  },
};
