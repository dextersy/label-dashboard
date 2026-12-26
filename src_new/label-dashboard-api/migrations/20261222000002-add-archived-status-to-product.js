'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface) {
    // ALTER TYPE cannot run inside a transaction; use { transaction: false }
    await queryInterface.sequelize.query(
      `ALTER TYPE enum_product_status ADD VALUE IF NOT EXISTS 'archived'`,
      { transaction: false }
    );
  },

  async down(queryInterface) {
    // Move archived products back to inactive before reverting the ENUM.
    // Compare as text: rolling back 000003 first already removes 'archived' from the type.
    await queryInterface.sequelize.query(
      `UPDATE product SET status = 'inactive' WHERE status::text = 'archived'`
    );
    // PostgreSQL cannot remove ENUM values, so recreate the type without 'archived'.
    // The column default depends on the type and must be dropped before, and restored after.
    await queryInterface.sequelize.query(`
      ALTER TABLE product ALTER COLUMN status DROP DEFAULT;
      ALTER TABLE product ALTER COLUMN status TYPE VARCHAR(50);
      DROP TYPE enum_product_status;
      CREATE TYPE enum_product_status AS ENUM ('active', 'inactive');
      ALTER TABLE product ALTER COLUMN status TYPE enum_product_status USING status::enum_product_status;
      ALTER TABLE product ALTER COLUMN status SET DEFAULT 'active';
    `);
  },
};
