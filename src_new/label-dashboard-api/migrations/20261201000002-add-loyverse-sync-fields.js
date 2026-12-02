'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    // brand table: add loyverse sync fields
    await queryInterface.addColumn('brand', 'loyverse_webhook_secret', {
      type: Sequelize.STRING(255),
      allowNull: true,
    });
    await queryInterface.addColumn('brand', 'loyverse_webhook_id', {
      type: Sequelize.STRING(255),
      allowNull: true,
    });
    await queryInterface.addColumn('brand', 'loyverse_store_id', {
      type: Sequelize.STRING(255),
      allowNull: true,
    });

    // product table: add loyverse sync fields
    await queryInterface.addColumn('product', 'loyverse_id', {
      type: Sequelize.STRING(255),
      allowNull: true,
    });
    await queryInterface.addColumn('product', 'sync_to_loyverse', {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
    await queryInterface.addColumn('product', 'loyverse_inventory_location_id', {
      type: Sequelize.INTEGER,
      allowNull: true,
    });

    // product_variant table: add loyverse_id
    await queryInterface.addColumn('product_variant', 'loyverse_id', {
      type: Sequelize.STRING(255),
      allowNull: true,
    });
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.removeColumn('brand', 'loyverse_webhook_secret');
    await queryInterface.removeColumn('brand', 'loyverse_webhook_id');
    await queryInterface.removeColumn('brand', 'loyverse_store_id');

    await queryInterface.removeColumn('product', 'loyverse_id');
    await queryInterface.removeColumn('product', 'sync_to_loyverse');
    await queryInterface.removeColumn('product', 'loyverse_inventory_location_id');

    await queryInterface.removeColumn('product_variant', 'loyverse_id');
  },
};
