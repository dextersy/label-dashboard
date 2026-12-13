'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('product', 'woocommerce_preorder', {
      type: Sequelize.BOOLEAN,
      allowNull: true,
      defaultValue: null,
    });
    await queryInterface.addColumn('product', 'woocommerce_shipping_class', {
      type: Sequelize.STRING(255),
      allowNull: true,
      defaultValue: null,
    });
    await queryInterface.addColumn('product', 'woocommerce_tags', {
      type: Sequelize.TEXT,
      allowNull: true,
      defaultValue: null,
    });
    await queryInterface.addColumn('product', 'woocommerce_original_price', {
      type: Sequelize.DECIMAL(10, 2),
      allowNull: true,
      defaultValue: null,
    });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('product', 'woocommerce_preorder');
    await queryInterface.removeColumn('product', 'woocommerce_shipping_class');
    await queryInterface.removeColumn('product', 'woocommerce_tags');
    await queryInterface.removeColumn('product', 'woocommerce_original_price');
  },
};
