'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(
      `ALTER TYPE enum_product_status ADD VALUE IF NOT EXISTS 'archived'`,
      { transaction: false }
    );
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(
      `UPDATE product SET status = 'inactive' WHERE status = 'archived'`
    );
    await queryInterface.sequelize.query(`
      ALTER TABLE product ALTER COLUMN status TYPE VARCHAR(50);
      DROP TYPE enum_product_status;
      CREATE TYPE enum_product_status AS ENUM ('active', 'inactive');
      ALTER TABLE product ALTER COLUMN status TYPE enum_product_status USING status::enum_product_status;
    `, { transaction: false });
  },
};
