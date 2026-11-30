'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    // Add 'sale' to the type enum
    await queryInterface.sequelize.query(
      `ALTER TYPE "enum_inventory_transaction_type" ADD VALUE IF NOT EXISTS 'sale';`
    );

    await queryInterface.addColumn('inventory_transaction', 'source', {
      type: Sequelize.STRING(50),
      allowNull: true,
    });
    await queryInterface.addColumn('inventory_transaction', 'source_reference', {
      type: Sequelize.STRING(255),
      allowNull: true,
    });

    // Index to speed up idempotency checks in the webhook handler
    await queryInterface.addIndex('inventory_transaction', ['source_reference'], {
      name: 'inventory_transaction_source_reference',
    });
  },

  async down(queryInterface) {
    await queryInterface.removeIndex('inventory_transaction', 'inventory_transaction_source_reference');
    await queryInterface.removeColumn('inventory_transaction', 'source_reference');
    await queryInterface.removeColumn('inventory_transaction', 'source');
    // Note: PostgreSQL does not support removing enum values directly.
    // The 'sale' value will remain in the enum type after rollback.
  },
};
