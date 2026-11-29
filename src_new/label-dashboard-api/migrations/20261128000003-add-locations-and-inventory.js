'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    // Create location table
    await queryInterface.createTable('location', {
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
        type: Sequelize.STRING(255),
        allowNull: false,
      },
      description: {
        type: Sequelize.TEXT,
        allowNull: true,
      },
      address: {
        type: Sequelize.STRING(500),
        allowNull: true,
      },
      city: {
        type: Sequelize.STRING(100),
        allowNull: true,
      },
      country: {
        type: Sequelize.STRING(100),
        allowNull: true,
      },
      contact_person: {
        type: Sequelize.STRING(255),
        allowNull: true,
      },
      contact_phone: {
        type: Sequelize.STRING(50),
        allowNull: true,
      },
      contact_email: {
        type: Sequelize.STRING(255),
        allowNull: true,
      },
      is_default: {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: false,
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

    await queryInterface.addIndex('location', ['brand_id'], { name: 'location_brand_id_idx' });
    // Partial unique index: only one default per brand
    await queryInterface.sequelize.query(
      `CREATE UNIQUE INDEX location_brand_default_unique ON location (brand_id) WHERE is_default = true`
    );

    // Create product_inventory table
    await queryInterface.createTable('product_inventory', {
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
      location_id: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'location', key: 'id' },
        onDelete: 'CASCADE',
      },
      quantity: {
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

    await queryInterface.addIndex('product_inventory', ['product_id', 'location_id'], {
      unique: true,
      name: 'product_inventory_product_location_unique',
    });
    await queryInterface.addIndex('product_inventory', ['location_id'], { name: 'product_inventory_location_id_idx' });

    // Create inventory_transaction table
    await queryInterface.createTable('inventory_transaction', {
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
      location_id: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'location', key: 'id' },
        onDelete: 'CASCADE',
      },
      related_location_id: {
        type: Sequelize.INTEGER,
        allowNull: true,
        references: { model: 'location', key: 'id' },
        onDelete: 'SET NULL',
      },
      type: {
        type: Sequelize.ENUM('adjustment', 'transfer_out', 'transfer_in'),
        allowNull: false,
      },
      quantity_change: {
        type: Sequelize.INTEGER,
        allowNull: false,
      },
      quantity_after: {
        type: Sequelize.INTEGER,
        allowNull: false,
      },
      notes: {
        type: Sequelize.TEXT,
        allowNull: true,
      },
      created_by_user_id: {
        type: Sequelize.INTEGER,
        allowNull: true,
        references: { model: 'user', key: 'id' },
        onDelete: 'SET NULL',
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

    await queryInterface.addIndex('inventory_transaction', ['product_id'], { name: 'inventory_transaction_product_id_idx' });
    await queryInterface.addIndex('inventory_transaction', ['location_id'], { name: 'inventory_transaction_location_id_idx' });
    await queryInterface.addIndex('inventory_transaction', ['product_id', 'location_id'], { name: 'inventory_transaction_product_location_idx' });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('inventory_transaction');
    await queryInterface.dropTable('product_inventory');
    await queryInterface.dropTable('location');

    // Drop the ENUM type for inventory_transaction type (Postgres specific)
    await queryInterface.sequelize.query(
      `DROP TYPE IF EXISTS "enum_inventory_transaction_type"`
    );
  },
};
