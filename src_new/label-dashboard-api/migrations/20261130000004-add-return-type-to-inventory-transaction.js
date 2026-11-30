'use strict';

module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(
      `ALTER TYPE enum_inventory_transaction_type ADD VALUE IF NOT EXISTS 'return';`
    );
  },

  async down() {
    // PostgreSQL does not support removing values from an enum.
    // To roll back, drop and recreate the enum without 'return' and
    // update the column — only safe if no rows use the value.
  },
};
