'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    // No foreign keys: entries must stay when the user or brand they are about is deleted
    await queryInterface.createTable('security_log', {
      id: { type: Sequelize.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false },
      logged_at: { type: Sequelize.DATE, allowNull: false },
      user_id: { type: Sequelize.INTEGER, allowNull: true },
      brand_id: { type: Sequelize.INTEGER, allowNull: true },
      category: { type: Sequelize.STRING(20), allowNull: false },
      action: { type: Sequelize.STRING(50), allowNull: false },
      path: { type: Sequelize.STRING(255), allowNull: true },
      details: { type: Sequelize.STRING(255), allowNull: true },
      status_code: { type: Sequelize.INTEGER, allowNull: true },
      ip: { type: Sequelize.STRING(45), allowNull: true },
      user_agent: { type: Sequelize.STRING(255), allowNull: true },
    });
    await queryInterface.addIndex('security_log', ['logged_at'], { name: 'security_log_logged_at' });
    await queryInterface.addIndex('security_log', ['user_id', 'category', 'logged_at'], { name: 'security_log_user_category_logged_at' });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('security_log');
  }
};
