'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('ai_chat_log', 'brand_id', {
      type: Sequelize.INTEGER,
      allowNull: true,
    });
    // Until now, only brand 1 could use the chat (AI_CHAT_BRAND_ID)
    await queryInterface.sequelize.query('UPDATE ai_chat_log SET brand_id = 1');
    await queryInterface.changeColumn('ai_chat_log', 'brand_id', {
      type: Sequelize.INTEGER,
      allowNull: false,
    });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('ai_chat_log', 'brand_id');
  }
};
