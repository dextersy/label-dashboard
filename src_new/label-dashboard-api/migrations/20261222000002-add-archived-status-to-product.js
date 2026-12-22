'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.changeColumn('product', 'status', {
      type: Sequelize.ENUM('active', 'inactive', 'archived'),
      allowNull: false,
      defaultValue: 'active',
    });
  },

  async down(queryInterface, Sequelize) {
    // Move archived products back to inactive before reverting the ENUM
    await queryInterface.sequelize.query(
      `UPDATE product SET status = 'inactive' WHERE status = 'archived'`
    );
    await queryInterface.changeColumn('product', 'status', {
      type: Sequelize.ENUM('active', 'inactive'),
      allowNull: false,
      defaultValue: 'active',
    });
  },
};
