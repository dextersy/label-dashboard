'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    // 1. Add has_variants to product
    await queryInterface.addColumn('product', 'has_variants', {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });

    // 2. Create product_attribute table
    await queryInterface.createTable('product_attribute', {
      id: {
        type: Sequelize.INTEGER,
        autoIncrement: true,
        primaryKey: true,
        allowNull: false,
      },
      brand_id: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'brand', key: 'id' },
        onDelete: 'CASCADE',
      },
      name: {
        type: Sequelize.STRING(100),
        allowNull: false,
      },
      sort_order: {
        type: Sequelize.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },
      created_at: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.fn('NOW'),
      },
      updated_at: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.fn('NOW'),
      },
    });

    await queryInterface.addIndex('product_attribute', ['brand_id'], { name: 'product_attribute_brand_id_idx' });
    await queryInterface.addIndex('product_attribute', ['brand_id', 'name'], {
      unique: true,
      name: 'product_attribute_brand_name_unique',
    });

    // 3. Create product_attribute_value table
    await queryInterface.createTable('product_attribute_value', {
      id: {
        type: Sequelize.INTEGER,
        autoIncrement: true,
        primaryKey: true,
        allowNull: false,
      },
      attribute_id: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'product_attribute', key: 'id' },
        onDelete: 'CASCADE',
      },
      value: {
        type: Sequelize.STRING(100),
        allowNull: false,
      },
      sort_order: {
        type: Sequelize.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },
      created_at: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.fn('NOW'),
      },
      updated_at: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.fn('NOW'),
      },
    });

    await queryInterface.addIndex('product_attribute_value', ['attribute_id'], { name: 'product_attribute_value_attr_id_idx' });
    await queryInterface.addIndex('product_attribute_value', ['attribute_id', 'value'], {
      unique: true,
      name: 'product_attribute_value_attr_value_unique',
    });

    // 4. Create product_variant table
    await queryInterface.createTable('product_variant', {
      id: {
        type: Sequelize.INTEGER,
        autoIncrement: true,
        primaryKey: true,
        allowNull: false,
      },
      product_id: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'product', key: 'id' },
        onDelete: 'CASCADE',
      },
      sku: {
        type: Sequelize.STRING(100),
        allowNull: true,
      },
      price_override: {
        type: Sequelize.DECIMAL(10, 2),
        allowNull: true,
      },
      status: {
        type: Sequelize.ENUM('active', 'inactive'),
        allowNull: false,
        defaultValue: 'active',
      },
      created_at: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.fn('NOW'),
      },
      updated_at: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.fn('NOW'),
      },
    });

    await queryInterface.addIndex('product_variant', ['product_id'], { name: 'product_variant_product_id_idx' });
    await queryInterface.addIndex('product_variant', ['product_id', 'status'], { name: 'product_variant_product_status_idx' });

    // 5. Create product_variant_attribute join table
    await queryInterface.createTable('product_variant_attribute', {
      variant_id: {
        type: Sequelize.INTEGER,
        allowNull: false,
        primaryKey: true,
        references: { model: 'product_variant', key: 'id' },
        onDelete: 'CASCADE',
      },
      attribute_value_id: {
        type: Sequelize.INTEGER,
        allowNull: false,
        primaryKey: true,
        references: { model: 'product_attribute_value', key: 'id' },
        onDelete: 'CASCADE',
      },
    });

    await queryInterface.addIndex('product_variant_attribute', ['variant_id'], { name: 'product_variant_attribute_variant_id_idx' });
    await queryInterface.addIndex('product_variant_attribute', ['attribute_value_id'], { name: 'product_variant_attribute_value_id_idx' });

    // 6. Add variant_id to product_inventory
    await queryInterface.addColumn('product_inventory', 'variant_id', {
      type: Sequelize.INTEGER,
      allowNull: true,
      references: { model: 'product_variant', key: 'id' },
      onDelete: 'CASCADE',
    });

    // Drop the old unique constraint (product_id, location_id) — no longer correct with variants
    await queryInterface.removeIndex('product_inventory', 'product_inventory_product_location_unique');

    // Create two partial unique indexes to cover both cases
    await queryInterface.sequelize.query(
      `CREATE UNIQUE INDEX product_inventory_no_variant_unique
       ON product_inventory (product_id, location_id)
       WHERE variant_id IS NULL`
    );
    await queryInterface.sequelize.query(
      `CREATE UNIQUE INDEX product_inventory_with_variant_unique
       ON product_inventory (product_id, location_id, variant_id)
       WHERE variant_id IS NOT NULL`
    );

    await queryInterface.addIndex('product_inventory', ['variant_id'], { name: 'product_inventory_variant_id_idx' });

    // 7. Add variant_id to inventory_transaction
    await queryInterface.addColumn('inventory_transaction', 'variant_id', {
      type: Sequelize.INTEGER,
      allowNull: true,
      references: { model: 'product_variant', key: 'id' },
      onDelete: 'SET NULL',
    });

    await queryInterface.addIndex('inventory_transaction', ['variant_id'], { name: 'inventory_transaction_variant_id_idx' });
  },

  async down(queryInterface) {
    // Reverse order

    // Remove variant_id from inventory_transaction
    await queryInterface.removeIndex('inventory_transaction', 'inventory_transaction_variant_id_idx');
    await queryInterface.removeColumn('inventory_transaction', 'variant_id');

    // Restore product_inventory
    await queryInterface.removeIndex('product_inventory', 'product_inventory_variant_id_idx');
    await queryInterface.sequelize.query(`DROP INDEX IF EXISTS product_inventory_with_variant_unique`);
    await queryInterface.sequelize.query(`DROP INDEX IF EXISTS product_inventory_no_variant_unique`);
    await queryInterface.addIndex('product_inventory', ['product_id', 'location_id'], {
      unique: true,
      name: 'product_inventory_product_location_unique',
    });
    await queryInterface.removeColumn('product_inventory', 'variant_id');

    // Drop new tables
    await queryInterface.dropTable('product_variant_attribute');
    await queryInterface.dropTable('product_variant');
    await queryInterface.dropTable('product_attribute_value');
    await queryInterface.dropTable('product_attribute');

    // Remove has_variants from product
    await queryInterface.removeColumn('product', 'has_variants');

    // Drop ENUM type for product_variant status
    await queryInterface.sequelize.query(`DROP TYPE IF EXISTS "enum_product_variant_status"`);
  },
};
