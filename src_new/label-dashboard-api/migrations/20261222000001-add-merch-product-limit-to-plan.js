'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('plan', 'limit_merch_products', {
      type: Sequelize.INTEGER,
      allowNull: true,
      defaultValue: null,
      after: 'limit_admin_users',
    });

    await queryInterface.addColumn('brand_plan', 'override_limit_merch_products', {
      type: Sequelize.INTEGER,
      allowNull: true,
      defaultValue: null,
      after: 'override_limit_admin_users',
    });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('brand_plan', 'override_limit_merch_products');
    await queryInterface.removeColumn('plan', 'limit_merch_products');
  },
};
