'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('product', 'ignore_woocommerce_sync', {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
    await queryInterface.addColumn('product', 'ignore_loyverse_sync', {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
    await queryInterface.addColumn('product_category', 'ignore_woocommerce_sync', {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
    await queryInterface.addColumn('product_category', 'ignore_loyverse_sync', {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.removeColumn('product', 'ignore_woocommerce_sync');
    await queryInterface.removeColumn('product', 'ignore_loyverse_sync');
    await queryInterface.removeColumn('product_category', 'ignore_woocommerce_sync');
    await queryInterface.removeColumn('product_category', 'ignore_loyverse_sync');
  }
};
