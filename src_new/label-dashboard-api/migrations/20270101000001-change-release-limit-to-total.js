'use strict';

// The release limit used to be per artist and is now a total for the label, in new columns.
// Values are converted to artists x releases per artist. If either number is unlimited (null), so is the total.
// The old *_releases_per_artist columns are kept on purpose but no longer used: the previous API version
// still reads them while a deploy is running, and after a rollback.

// Same as MAX_LIMIT_OVERRIDE in brandController.ts. Keeps very large limits from overflowing the INTEGER columns.
const MAX_LIMIT = 10000000;

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const column = { type: Sequelize.INTEGER, allowNull: true };
      await queryInterface.addColumn('plan', 'limit_releases', column, { transaction });
      await queryInterface.addColumn('brand_plan', 'override_limit_releases', column, { transaction });

      // LEAST ignores nulls, so unlimited plans must be left out or they would get MAX_LIMIT
      await queryInterface.sequelize.query(
        `UPDATE plan
         SET limit_releases = LEAST(limit_artists::bigint * limit_releases_per_artist, ${MAX_LIMIT})
         WHERE limit_artists IS NOT NULL AND limit_releases_per_artist IS NOT NULL`,
        { transaction }
      );

      // Only existing release overrides. All other labels follow their plan, also when they change plans.
      await queryInterface.sequelize.query(
        `UPDATE brand_plan bp
         SET override_limit_releases = LEAST(
           COALESCE(bp.override_limit_artists, p.limit_artists)::bigint * bp.override_limit_releases_per_artist, ${MAX_LIMIT})
         FROM plan p
         WHERE p.id = bp.plan_id
           AND bp.override_limit_releases_per_artist IS NOT NULL
           AND COALESCE(bp.override_limit_artists, p.limit_artists) IS NOT NULL`,
        { transaction }
      );
    });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.removeColumn('brand_plan', 'override_limit_releases', { transaction });
      await queryInterface.removeColumn('plan', 'limit_releases', { transaction });
    });
  },
};
