'use strict';
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('brand', 'wordpress_enabled', { type: Sequelize.BOOLEAN, defaultValue: false, allowNull: false });
    await queryInterface.addColumn('brand', 'wordpress_url', { type: Sequelize.STRING(500), allowNull: true });
    await queryInterface.addColumn('brand', 'wordpress_username', { type: Sequelize.STRING(255), allowNull: true });
    await queryInterface.addColumn('brand', 'wordpress_app_password', { type: Sequelize.STRING(255), allowNull: true });
  },
  async down(queryInterface) {
    await queryInterface.removeColumn('brand', 'wordpress_enabled');
    await queryInterface.removeColumn('brand', 'wordpress_url');
    await queryInterface.removeColumn('brand', 'wordpress_username');
    await queryInterface.removeColumn('brand', 'wordpress_app_password');
  }
};
