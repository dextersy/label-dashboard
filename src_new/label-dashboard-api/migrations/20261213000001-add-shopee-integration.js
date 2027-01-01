'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    // Add shipping/dimension fields to product table (generic, not Shopee-specific)
    await queryInterface.addColumn('product', 'weight', {
      type: Sequelize.DECIMAL(8, 3),
      allowNull: true,
      defaultValue: null,
    });
    await queryInterface.addColumn('product', 'package_length', {
      type: Sequelize.DECIMAL(8, 2),
      allowNull: true,
      defaultValue: null,
    });
    await queryInterface.addColumn('product', 'package_width', {
      type: Sequelize.DECIMAL(8, 2),
      allowNull: true,
      defaultValue: null,
    });
    await queryInterface.addColumn('product', 'package_height', {
      type: Sequelize.DECIMAL(8, 2),
      allowNull: true,
      defaultValue: null,
    });

    // Shopee-specific product fields
    await queryInterface.addColumn('product', 'shopee_id', {
      type: Sequelize.BIGINT,
      allowNull: true,
      defaultValue: null,
    });
    await queryInterface.addColumn('product', 'sync_to_shopee', {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
    await queryInterface.addColumn('product', 'shopee_inventory_location_id', {
      type: Sequelize.INTEGER,
      allowNull: true,
      defaultValue: null,
    });
    await queryInterface.addColumn('product', 'ignore_shopee_sync', {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
    await queryInterface.addColumn('product', 'shopee_is_preorder', {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
    await queryInterface.addColumn('product', 'shopee_days_to_ship', {
      type: Sequelize.INTEGER,
      allowNull: true,
      defaultValue: null,
    });

    // Shopee brand-level credential fields
    await queryInterface.addColumn('brand', 'shopee_enabled', {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
    await queryInterface.addColumn('brand', 'shopee_partner_id', {
      type: Sequelize.INTEGER,
      allowNull: true,
      defaultValue: null,
    });
    await queryInterface.addColumn('brand', 'shopee_partner_key', {
      type: Sequelize.STRING(255),
      allowNull: true,
      defaultValue: null,
    });
    await queryInterface.addColumn('brand', 'shopee_shop_id', {
      type: Sequelize.BIGINT,
      allowNull: true,
      defaultValue: null,
    });
    await queryInterface.addColumn('brand', 'shopee_access_token', {
      type: Sequelize.TEXT,
      allowNull: true,
      defaultValue: null,
    });
    await queryInterface.addColumn('brand', 'shopee_refresh_token', {
      type: Sequelize.TEXT,
      allowNull: true,
      defaultValue: null,
    });
    await queryInterface.addColumn('brand', 'shopee_access_token_expires_at', {
      type: Sequelize.BIGINT,
      allowNull: true,
      defaultValue: null,
    });
    await queryInterface.addColumn('brand', 'shopee_refresh_token_expires_at', {
      type: Sequelize.BIGINT,
      allowNull: true,
      defaultValue: null,
    });
    await queryInterface.addColumn('brand', 'shopee_push_registered', {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
  },

  async down(queryInterface, Sequelize) {
    // Remove brand Shopee fields
    await queryInterface.removeColumn('brand', 'shopee_push_registered');
    await queryInterface.removeColumn('brand', 'shopee_refresh_token_expires_at');
    await queryInterface.removeColumn('brand', 'shopee_access_token_expires_at');
    await queryInterface.removeColumn('brand', 'shopee_refresh_token');
    await queryInterface.removeColumn('brand', 'shopee_access_token');
    await queryInterface.removeColumn('brand', 'shopee_shop_id');
    await queryInterface.removeColumn('brand', 'shopee_partner_key');
    await queryInterface.removeColumn('brand', 'shopee_partner_id');
    await queryInterface.removeColumn('brand', 'shopee_enabled');

    // Remove product Shopee fields
    await queryInterface.removeColumn('product', 'shopee_days_to_ship');
    await queryInterface.removeColumn('product', 'shopee_is_preorder');
    await queryInterface.removeColumn('product', 'ignore_shopee_sync');
    await queryInterface.removeColumn('product', 'shopee_inventory_location_id');
    await queryInterface.removeColumn('product', 'sync_to_shopee');
    await queryInterface.removeColumn('product', 'shopee_id');

    // Remove generic shipping fields
    await queryInterface.removeColumn('product', 'package_height');
    await queryInterface.removeColumn('product', 'package_width');
    await queryInterface.removeColumn('product', 'package_length');
    await queryInterface.removeColumn('product', 'weight');
  },
};
