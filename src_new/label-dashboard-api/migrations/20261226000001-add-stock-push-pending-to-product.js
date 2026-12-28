'use strict';

/** Marks products whose stock changed while they were locked, so it can be pushed to channels on unlock. */
/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('product', 'stock_push_pending', {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('product', 'stock_push_pending');
  },
};
