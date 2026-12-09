'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('sync_ignore_external', {
      id: {
        type: Sequelize.INTEGER,
        autoIncrement: true,
        primaryKey: true,
        allowNull: false,
      },
      brand_id: {
        type: Sequelize.INTEGER,
        allowNull: false,
      },
      integration: {
        type: Sequelize.ENUM('woocommerce', 'loyverse'),
        allowNull: false,
      },
      item_type: {
        type: Sequelize.ENUM('product', 'category'),
        allowNull: false,
      },
      external_id: {
        type: Sequelize.STRING(128),
        allowNull: false,
      },
      created_at: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.literal('NOW()'),
      },
      updated_at: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.literal('NOW()'),
      },
    });

    await queryInterface.addIndex('sync_ignore_external', ['brand_id', 'integration', 'item_type', 'external_id'], {
      unique: true,
      name: 'sync_ignore_external_unique',
    });
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.dropTable('sync_ignore_external');
    await queryInterface.sequelize.query('DROP TYPE IF EXISTS "enum_sync_ignore_external_integration";');
    await queryInterface.sequelize.query('DROP TYPE IF EXISTS "enum_sync_ignore_external_item_type";');
  }
};
