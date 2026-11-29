'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('product', 'woocommerce_inventory_location_id', {
      type: Sequelize.INTEGER,
      allowNull: true,
      references: { model: 'location', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'SET NULL',
    });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('product', 'woocommerce_inventory_location_id');
  },
};
