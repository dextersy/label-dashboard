'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    // Add the new track_inventory column (default false)
    await queryInterface.addColumn('product', 'track_inventory', {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });

    // Enable track_inventory for any product that already has inventory data
    await queryInterface.sequelize.query(`
      UPDATE product
      SET track_inventory = TRUE
      WHERE id IN (
        SELECT DISTINCT product_id FROM product_inventory
      )
    `);
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.removeColumn('product', 'track_inventory');
  },
};
