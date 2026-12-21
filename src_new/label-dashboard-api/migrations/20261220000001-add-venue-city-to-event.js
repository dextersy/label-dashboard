'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('event', 'venue_city', {
      type: Sequelize.STRING(255),
      allowNull: true,
    });

    // Backfill: parse city from venue_address (second-to-last comma-separated component)
    await queryInterface.sequelize.query(`
      UPDATE "event"
      SET venue_city = TRIM(split_part(venue_address, ',', GREATEST(array_length(string_to_array(venue_address, ','), 1) - 1, 1)))
      WHERE venue_address IS NOT NULL AND venue_address <> ''
    `);
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('event', 'venue_city');
  }
};
