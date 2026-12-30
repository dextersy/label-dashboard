'use strict';

// brand.feature_* becomes an override: true/false set by the parent label, NULL = follow the plan.
const DEFAULTS = {
  feature_music_workspace: true,
  feature_campaigns_workspace: true,
  feature_merch_workspace: false,
  feature_sublabels: true,
  feature_artist_profiles: true,
  feature_music_releases: true,
};

// Until now these were only on the plan, and not enforced
const NEW_COLUMNS = ['feature_events', 'feature_fundraisers', 'feature_press_campaigns', 'feature_sync_licensing'];

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const run = (sql) => queryInterface.sequelize.query(sql, { transaction });

      for (const [column, defaultValue] of Object.entries(DEFAULTS)) {
        await run(`ALTER TABLE brand ALTER COLUMN ${column} DROP NOT NULL, ALTER COLUMN ${column} DROP DEFAULT`);

        // A value equal to the old default was most likely never chosen, so follow the plan. Kept as they are:
        // - labels without a parent, because no other label could turn a feature back on for them
        // - labels without a plan
        // Sublabels are off by default, so that feature is only kept for labels that have active ones.
        await run(`
          UPDATE brand SET ${column} = NULL
          WHERE ${column} = ${defaultValue}
            AND ${column === 'feature_sublabels'
              ? 'NOT EXISTS (SELECT 1 FROM brand child WHERE child.parent_brand = brand.id AND child.is_active)'
              : `parent_brand IS NOT NULL
                AND EXISTS (SELECT 1 FROM brand_plan bp WHERE bp.brand_id = brand.id)`}
        `);
      }

      await run('ALTER TABLE plan ALTER COLUMN feature_sublabels SET DEFAULT FALSE');

      for (const column of NEW_COLUMNS) {
        await queryInterface.addColumn('brand', column, { type: Sequelize.BOOLEAN, allowNull: true }, { transaction });
        // Labels whose campaigns workspace was kept on above also keep everything in it
        await run(`UPDATE brand SET ${column} = TRUE WHERE feature_campaigns_workspace`);
      }
    });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      for (const column of NEW_COLUMNS) await queryInterface.removeColumn('brand', column, { transaction });
      await queryInterface.sequelize.query('ALTER TABLE plan ALTER COLUMN feature_sublabels SET DEFAULT TRUE', { transaction });
      for (const [column, defaultValue] of Object.entries(DEFAULTS)) {
        await queryInterface.sequelize.query(
          `UPDATE brand SET ${column} = ${defaultValue} WHERE ${column} IS NULL`, { transaction });
        await queryInterface.sequelize.query(
          `ALTER TABLE brand ALTER COLUMN ${column} SET DEFAULT ${defaultValue}, ALTER COLUMN ${column} SET NOT NULL`, { transaction });
      }
    });
  },
};
