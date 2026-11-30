'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface) {
    await queryInterface.removeColumn('product', 'sync_inventory_to_woocommerce');
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.addColumn('product', 'sync_inventory_to_woocommerce', {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    });
  },
};
