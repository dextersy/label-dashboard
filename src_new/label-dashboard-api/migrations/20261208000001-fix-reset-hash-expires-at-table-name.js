'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    // Fix for 20261207000002 which incorrectly used 'users' instead of 'user'
    // If the column already exists on 'user', this is a no-op via the check below
    const tableDesc = await queryInterface.describeTable('user');
    if (!tableDesc.reset_hash_expires_at) {
      await queryInterface.addColumn('user', 'reset_hash_expires_at', {
        type: Sequelize.DATE,
        allowNull: true,
        defaultValue: null,
      });
    }
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.removeColumn('user', 'reset_hash_expires_at');
  }
};
