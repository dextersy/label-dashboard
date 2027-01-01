'use strict';

// The release limit used to be per artist and is now a total for the label.
// Values are converted to artists x releases per artist, the most a label could have with all its artist slots full.
// If either number is unlimited (null), so was the total.

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.renameColumn('plan', 'limit_releases_per_artist', 'limit_releases', { transaction });
      await queryInterface.renameColumn('brand_plan', 'override_limit_releases_per_artist', 'override_limit_releases', { transaction });

      // Overrides first, while the plan still has its per-artist value. An override of the artist limit
      // also changed the total, so those labels need a release override too.
      await queryInterface.sequelize.query(
        `UPDATE brand_plan bp
         SET override_limit_releases =
           COALESCE(bp.override_limit_artists, p.limit_artists) * COALESCE(bp.override_limit_releases, p.limit_releases)
         FROM plan p
         WHERE p.id = bp.plan_id
           AND (bp.override_limit_artists IS NOT NULL OR bp.override_limit_releases IS NOT NULL)`,
        { transaction }
      );
      await queryInterface.sequelize.query(
        `UPDATE plan SET limit_releases = limit_artists * limit_releases`,
        { transaction }
      );
    });
  },

  // Approximate: a per-artist limit that became unlimited (because artists were) stays unlimited
  async down(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.sequelize.query(
        `UPDATE plan SET limit_releases = CEIL(limit_releases::numeric / NULLIF(limit_artists, 0))`,
        { transaction }
      );
      await queryInterface.sequelize.query(
        `UPDATE brand_plan bp
         SET override_limit_releases =
           CEIL(bp.override_limit_releases::numeric / NULLIF(COALESCE(bp.override_limit_artists, p.limit_artists), 0))
         FROM plan p
         WHERE p.id = bp.plan_id AND bp.override_limit_releases IS NOT NULL`,
        { transaction }
      );
      await queryInterface.renameColumn('brand_plan', 'override_limit_releases', 'override_limit_releases_per_artist', { transaction });
      await queryInterface.renameColumn('plan', 'limit_releases', 'limit_releases_per_artist', { transaction });
    });
  },
};
