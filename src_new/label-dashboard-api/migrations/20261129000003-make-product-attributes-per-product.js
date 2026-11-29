'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    // -------------------------------------------------------------------------
    // 1. Add product_id column (nullable — will be populated by backfill below)
    // -------------------------------------------------------------------------
    // Use IF NOT EXISTS so the migration is safe to re-run if it previously
    // failed partway through (the column may already exist).
    await queryInterface.sequelize.query(
      `ALTER TABLE product_attribute ADD COLUMN IF NOT EXISTS product_id INTEGER REFERENCES product(id) ON DELETE CASCADE`
    );

    // -------------------------------------------------------------------------
    // 2. Swap unique indexes before the backfill so ON CONFLICT clauses work.
    //    Drop the old brand-wide index first, then create the per-product one.
    // -------------------------------------------------------------------------
    await queryInterface.sequelize.query(
      `DROP INDEX IF EXISTS product_attribute_brand_name_unique`
    );

    await queryInterface.sequelize.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS product_attribute_product_name_unique
       ON product_attribute (product_id, name)
       WHERE product_id IS NOT NULL`
    );

    // -------------------------------------------------------------------------
    // 3. Backfill: for each brand-wide attribute (product_id IS NULL),
    //    find every product whose variants already use it, create a per-product
    //    copy of the attribute + its values, and remap the junction table rows.
    //    Then delete the original brand-wide attribute and its values.
    // -------------------------------------------------------------------------
    const [brandWideAttrs] = await queryInterface.sequelize.query(
      `SELECT id, brand_id, name, sort_order FROM product_attribute WHERE product_id IS NULL`
    );

    for (const attr of brandWideAttrs) {
      // All values for this attribute
      const [values] = await queryInterface.sequelize.query(
        `SELECT id, value, sort_order FROM product_attribute_value WHERE attribute_id = :attrId`,
        { replacements: { attrId: attr.id } }
      );

      // All distinct products that have at least one variant using this attribute
      const [products] = await queryInterface.sequelize.query(
        `SELECT DISTINCT pv.product_id
         FROM product_variant pv
         JOIN product_variant_attribute pva ON pva.variant_id = pv.id
         JOIN product_attribute_value pav ON pav.id = pva.attribute_value_id
         WHERE pav.attribute_id = :attrId`,
        { replacements: { attrId: attr.id } }
      );

      for (const { product_id } of products) {
        // Create a per-product copy of the attribute (idempotent via ON CONFLICT)
        const [[newAttr]] = await queryInterface.sequelize.query(
          `INSERT INTO product_attribute (brand_id, product_id, name, sort_order, created_at, updated_at)
           VALUES (:brandId, :productId, :name, :sortOrder, NOW(), NOW())
           ON CONFLICT (product_id, name) WHERE product_id IS NOT NULL
           DO UPDATE SET updated_at = NOW()
           RETURNING id`,
          { replacements: { brandId: attr.brand_id, productId: product_id, name: attr.name, sortOrder: attr.sort_order } }
        );
        const newAttrId = newAttr.id;

        // Create per-product copies of each value and remap the junction rows (idempotent)
        for (const val of values) {
          const [[newVal]] = await queryInterface.sequelize.query(
            `INSERT INTO product_attribute_value (attribute_id, value, sort_order, created_at, updated_at)
             VALUES (:attrId, :value, :sortOrder, NOW(), NOW())
             ON CONFLICT (attribute_id, value) DO UPDATE SET updated_at = NOW()
             RETURNING id`,
            { replacements: { attrId: newAttrId, value: val.value, sortOrder: val.sort_order } }
          );
          const newValId = newVal.id;

          // Remap junction rows: for variants belonging to this product that
          // point to the old brand-wide value, switch them to the new per-product value.
          await queryInterface.sequelize.query(
            `UPDATE product_variant_attribute pva
             SET attribute_value_id = :newValId
             FROM product_variant pv
             WHERE pva.variant_id = pv.id
               AND pv.product_id = :productId
               AND pva.attribute_value_id = :oldValId`,
            { replacements: { newValId, productId: product_id, oldValId: val.id } }
          );
        }
      }

      // Delete old brand-wide values and the attribute itself.
      // Any junction rows still referencing these values are for products with
      // no variants yet (edge case) — cascade will handle the values, and the
      // junction FK constraint will catch orphans (should be none after remapping).
      await queryInterface.sequelize.query(
        `DELETE FROM product_attribute_value WHERE attribute_id = :attrId`,
        { replacements: { attrId: attr.id } }
      );
      await queryInterface.sequelize.query(
        `DELETE FROM product_attribute WHERE id = :attrId`,
        { replacements: { attrId: attr.id } }
      );
    }

  },

  async down(queryInterface) {
    // Note: reversing the backfill is not attempted — data was split per-product
    // and cannot be safely merged back without potential name collisions.
    await queryInterface.sequelize.query(
      `DROP INDEX IF EXISTS product_attribute_product_name_unique`
    );

    await queryInterface.addIndex('product_attribute', {
      fields: ['brand_id', 'name'],
      unique: true,
      name: 'product_attribute_brand_name_unique',
    });

    await queryInterface.removeColumn('product_attribute', 'product_id');
  },
};
