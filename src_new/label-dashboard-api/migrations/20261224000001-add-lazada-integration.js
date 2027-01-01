'use strict';

/**
 * Adds Lazada credentials/linkage plus the generic shipping fields Lazada requires.
 *
 * The shipping fields (weight, package_*) are platform-neutral and may already have
 * been created by another marketplace integration's migration, so every column is
 * only added when missing.
 */

const SHIPPING_COLUMNS = ['weight', 'package_length', 'package_width', 'package_height'];

const columns = (Sequelize) => ({
  product: {
    weight: { type: Sequelize.DECIMAL(8, 3), allowNull: true },
    package_length: { type: Sequelize.DECIMAL(8, 2), allowNull: true },
    package_width: { type: Sequelize.DECIMAL(8, 2), allowNull: true },
    package_height: { type: Sequelize.DECIMAL(8, 2), allowNull: true },
    // Marketplace IDs are opaque strings: Postgres returns BIGINT as a string anyway,
    // which silently breaks === / Map lookups against numeric API values.
    lazada_id: { type: Sequelize.STRING(32), allowNull: true },
    lazada_sku_id: { type: Sequelize.STRING(32), allowNull: true },
    lazada_category_id: { type: Sequelize.STRING(32), allowNull: true },
    sync_to_lazada: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
    lazada_inventory_location_id: { type: Sequelize.INTEGER, allowNull: true },
    lazada_is_preorder: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
    lazada_days_to_ship: { type: Sequelize.INTEGER, allowNull: true },
  },
  product_variant: {
    lazada_sku_id: { type: Sequelize.STRING(32), allowNull: true },
  },
  brand: {
    lazada_enabled: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
    lazada_app_key: { type: Sequelize.STRING(64), allowNull: true },
    lazada_app_secret: { type: Sequelize.STRING(255), allowNull: true },
    lazada_seller_id: { type: Sequelize.STRING(64), allowNull: true },
    lazada_country: { type: Sequelize.STRING(8), allowNull: true },
    lazada_access_token: { type: Sequelize.TEXT, allowNull: true },
    lazada_refresh_token: { type: Sequelize.TEXT, allowNull: true },
    lazada_access_token_expires_at: { type: Sequelize.DATE, allowNull: true },
    lazada_refresh_token_expires_at: { type: Sequelize.DATE, allowNull: true },
    lazada_webhook_last_received_at: { type: Sequelize.DATE, allowNull: true },
  },
});

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      for (const [table, defs] of Object.entries(columns(Sequelize))) {
        const existing = await queryInterface.describeTable(table, { transaction });
        for (const [name, def] of Object.entries(defs)) {
          if (!existing[name]) await queryInterface.addColumn(table, name, def, { transaction });
        }
      }
    });
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      for (const [table, defs] of Object.entries(columns(Sequelize))) {
        const existing = await queryInterface.describeTable(table, { transaction });
        for (const name of Object.keys(defs)) {
          // Leave the shared shipping fields alone if another marketplace still uses them.
          if (SHIPPING_COLUMNS.includes(name) && existing.shopee_id) continue;
          if (existing[name]) await queryInterface.removeColumn(table, name, { transaction });
        }
      }
    });
  },
};
