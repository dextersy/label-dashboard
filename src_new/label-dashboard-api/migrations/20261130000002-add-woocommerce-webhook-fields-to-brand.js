'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('brand', 'woocommerce_webhook_secret', {
      type: Sequelize.STRING(255),
      allowNull: true,
    });
    await queryInterface.addColumn('brand', 'woocommerce_webhook_id', {
      type: Sequelize.INTEGER,
      allowNull: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('brand', 'woocommerce_webhook_secret');
    await queryInterface.removeColumn('brand', 'woocommerce_webhook_id');
  },
};
