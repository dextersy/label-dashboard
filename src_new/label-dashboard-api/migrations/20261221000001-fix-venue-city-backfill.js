'use strict';

module.exports = {
  async up(queryInterface) {
    // Re-backfill venue_city using corrected logic:
    // - Take the second-to-last comma-separated component (before country)
    // - Strip leading zip codes (e.g. "1300 Metro Manila" → "Metro Manila")
    await queryInterface.sequelize.query(`
      UPDATE "event"
      SET venue_city = TRIM(
        REGEXP_REPLACE(
          TRIM(split_part(
            venue_address,
            ',',
            GREATEST(array_length(string_to_array(venue_address, ','), 1) - 1, 1)
          )),
          '^\\d+\\s+', '', 'g'
        )
      )
      WHERE venue_address IS NOT NULL AND venue_address <> ''
    `);
  },

  async down() {
    // Not reversible — would require restoring the previous (incorrect) values
  }
};
