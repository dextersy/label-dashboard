'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('product_variant', 'image_id', {
      type: Sequelize.INTEGER,
      allowNull: true,
      references: { model: 'product_image', key: 'id' },
      onDelete: 'SET NULL',
    });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('product_variant', 'image_id');
  },
};
