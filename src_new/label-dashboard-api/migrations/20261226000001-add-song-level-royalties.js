'use strict';

/**
 * Per-song earnings, royalties and splits:
 * - earning.song_id and royalty.song_id (NULL = release- or product-level)
 * - per-type royalty splits on song_collaborator, mirroring release_artist
 * - unique (song_id, artist_id) on song_collaborator, after removing duplicates
 * - royalty.percentage_of_earning widened to NUMERIC(4,3): NUMERIC(3,3) cannot store a 100% split
 */

const TYPES = ['streaming', 'sync', 'download', 'physical'];
// Name used by the original MySQL schema, in case the index was carried over
const UNIQUE_INDEX = 'unique_song_artist_collaborator';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      for (const table of ['earning', 'royalty']) {
        await queryInterface.addColumn(table, 'song_id', {
          type: Sequelize.INTEGER,
          allowNull: true,
          references: { model: 'song', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'SET NULL',
        }, { transaction });
        await queryInterface.addIndex(table, ['song_id'], { name: `idx_${table}_song_id`, transaction });
      }

      // An artist listed twice on a song would be paid twice
      await queryInterface.sequelize.query(`
        DELETE FROM song_collaborator a
        USING song_collaborator b
        WHERE a.song_id = b.song_id AND a.artist_id = b.artist_id AND a.id > b.id
      `, { transaction });
      await queryInterface.sequelize.query(
        `CREATE UNIQUE INDEX IF NOT EXISTS ${UNIQUE_INDEX} ON song_collaborator (song_id, artist_id)`,
        { transaction }
      );

      for (const type of TYPES) {
        await queryInterface.addColumn('song_collaborator', `${type}_royalty_percentage`, {
          type: Sequelize.DECIMAL(4, 3),
          allowNull: false,
          defaultValue: 0,
        }, { transaction });
        await queryInterface.addColumn('song_collaborator', `${type}_royalty_type`, {
          type: Sequelize.ENUM('Revenue', 'Profit'),
          allowNull: false,
          defaultValue: 'Revenue',
        }, { transaction });
      }

      // The first release a song was added to decides its initial splits
      const firstRelease = `
        SELECT DISTINCT ON (song_id) song_id, release_id
        FROM release_song
        ORDER BY song_id, id
      `;

      // Release artists are always collaborators on their songs. Add any that older songs are
      // missing, otherwise they would get no share of song-level earnings. Songs without any
      // collaborators are left alone: they fall back to the release's splits.
      await queryInterface.sequelize.query(`
        INSERT INTO song_collaborator (song_id, artist_id, "createdAt", "updatedAt")
        SELECT fr.song_id, ra.artist_id, NOW(), NOW()
        FROM (${firstRelease}) fr
        JOIN release_artist ra ON ra.release_id = fr.release_id
        WHERE EXISTS (SELECT 1 FROM song_collaborator sc WHERE sc.song_id = fr.song_id)
          AND NOT EXISTS (
            SELECT 1 FROM song_collaborator sc
            WHERE sc.song_id = fr.song_id AND sc.artist_id = ra.artist_id
          )
      `, { transaction });

      // Copy the release's splits. Collaborators who are not release artists stay at 0%.
      const assignments = TYPES.flatMap((type) => [
        `${type}_royalty_percentage = ra.${type}_royalty_percentage`,
        `${type}_royalty_type = ra.${type}_royalty_type::text::enum_song_collaborator_${type}_royalty_type`,
      ]);
      await queryInterface.sequelize.query(`
        UPDATE song_collaborator sc
        SET ${assignments.join(',\n            ')}
        FROM (${firstRelease}) fr
        JOIN release_artist ra ON ra.release_id = fr.release_id
        WHERE fr.song_id = sc.song_id AND ra.artist_id = sc.artist_id
      `, { transaction });

      await queryInterface.sequelize.query(
        'ALTER TABLE royalty ALTER COLUMN percentage_of_earning TYPE NUMERIC(4,3)',
        { transaction }
      );
    });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      // percentage_of_earning stays NUMERIC(4,3): narrowing it would fail on 100% royalties.
      // Collaborators added by the backfill are kept, as they are valid credits. So is the unique
      // index, which may have existed before this migration.
      for (const type of TYPES) {
        await queryInterface.removeColumn('song_collaborator', `${type}_royalty_percentage`, { transaction });
        await queryInterface.removeColumn('song_collaborator', `${type}_royalty_type`, { transaction });
        await queryInterface.sequelize.query(
          `DROP TYPE IF EXISTS "enum_song_collaborator_${type}_royalty_type"`,
          { transaction }
        );
      }
      for (const table of ['royalty', 'earning']) {
        await queryInterface.removeColumn(table, 'song_id', { transaction });
      }
    });
  },
};
