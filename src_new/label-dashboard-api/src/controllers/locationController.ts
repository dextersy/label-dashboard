import { Request, Response } from 'express';
import { Location, ProductInventory, sequelize } from '../models';

interface AuthRequest extends Request {
  user?: any;
}

// GET /locations — list all locations for the brand
export const getLocations = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;

    const locations = await Location.findAll({
      where: { brand_id: brandId },
      order: [['is_default', 'DESC'], ['name', 'ASC']],
    });

    res.json(locations);
  } catch (error) {
    console.error('Get locations error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// POST /locations — create a location
export const createLocation = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const { name, description, address, city, country, contact_person, contact_phone, contact_email, is_default } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'Location name is required' });
    }

    const location = await sequelize.transaction(async (t) => {
      // If this is the first location for the brand, make it the default automatically
      const existingCount = await Location.count({ where: { brand_id: brandId }, transaction: t });
      const shouldBeDefault = is_default || existingCount === 0;

      // If making this the default, unset any existing default first
      if (shouldBeDefault) {
        await Location.update({ is_default: false }, { where: { brand_id: brandId, is_default: true }, transaction: t });
      }

      return Location.create({
        brand_id: brandId,
        name: name.trim(),
        description: description?.trim() || null,
        address: address?.trim() || null,
        city: city?.trim() || null,
        country: country?.trim() || null,
        contact_person: contact_person?.trim() || null,
        contact_phone: contact_phone?.trim() || null,
        contact_email: contact_email?.trim() || null,
        is_default: shouldBeDefault,
      }, { transaction: t });
    });

    res.status(201).json(location);
  } catch (error) {
    console.error('Create location error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// PUT /locations/:id — update a location
export const updateLocation = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const locationId = parseInt(req.params.id as string, 10);
    const { name, description, address, city, country, contact_person, contact_phone, contact_email, is_default } = req.body;

    const updated = await sequelize.transaction(async (t) => {
      const location = await Location.findOne({ where: { id: locationId, brand_id: brandId }, transaction: t, lock: t.LOCK.UPDATE });
      if (!location) return null;

      // Cannot un-default without setting another as default
      if (is_default === false && location.is_default) {
        throw Object.assign(new Error('Cannot remove default status. Set another location as default first.'), { status: 400 });
      }

      // If setting as default, unset current default inside the same transaction
      if (is_default && !location.is_default) {
        await Location.update({ is_default: false }, { where: { brand_id: brandId, is_default: true }, transaction: t });
        location.is_default = true;
      }

      if (name !== undefined) location.name = name.trim();
      if (description !== undefined) location.description = description?.trim() || null;
      if (address !== undefined) location.address = address?.trim() || null;
      if (city !== undefined) location.city = city?.trim() || null;
      if (country !== undefined) location.country = country?.trim() || null;
      if (contact_person !== undefined) location.contact_person = contact_person?.trim() || null;
      if (contact_phone !== undefined) location.contact_phone = contact_phone?.trim() || null;
      if (contact_email !== undefined) location.contact_email = contact_email?.trim() || null;

      await location.save({ transaction: t });
      return location;
    });

    if (!updated) {
      return res.status(404).json({ error: 'Location not found' });
    }

    res.json(updated);
  } catch (error: any) {
    if (error.status === 400) {
      return res.status(400).json({ error: error.message });
    }
    console.error('Update location error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

// DELETE /locations/:id — delete a location (only if no inventory)
export const deleteLocation = async (req: AuthRequest, res: Response) => {
  try {
    const brandId = req.user.brand_id;
    const locationId = parseInt(req.params.id as string, 10);

    const location = await Location.findOne({ where: { id: locationId, brand_id: brandId } });
    if (!location) {
      return res.status(404).json({ error: 'Location not found' });
    }

    if (location.is_default) {
      return res.status(400).json({ error: 'Cannot delete the default location. Set another location as default first.' });
    }

    // Prevent deletion if there is inventory at this location.
    // Lock inventory rows inside a transaction to prevent a TOCTOU race where
    // stock could be added between the check and the destroy.
    let stockError: { status: number; message: string } | null = null;
    await sequelize.transaction(async (t) => {
      const inventoryRows = await ProductInventory.findAll({
        where: { location_id: locationId },
        lock: t.LOCK.UPDATE,
        transaction: t,
      });
      const hasStock = inventoryRows.some((row: any) => row.quantity > 0);
      if (hasStock) {
        stockError = { status: 400, message: 'Cannot delete a location that has stock. Transfer all inventory out first.' };
        return;
      }
      await location.destroy({ transaction: t });
    });
    if (stockError) {
      return res.status((stockError as any).status).json({ error: (stockError as any).message });
    }

    res.json({ message: 'Location deleted' });
  } catch (error) {
    console.error('Delete location error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};
