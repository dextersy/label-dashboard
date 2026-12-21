import { Event, EventTag, EventDay, Brand } from '../models';
import { Op, literal } from 'sequelize';
import { sequelize } from '../config/database';
import { resolveEventCloseTime } from './eventCloseTime';

/**
 * Returns up to `limit` recommended events for a given source event.
 * Criteria: same venue_city (case-insensitive), ≥2 matching tags, upcoming, published,
 * listed_on_ticketing, ticketing_enabled, and not yet closed.
 */
export const getRecommendedEventsForEvent = async (sourceEventId: number, limit = 2): Promise<any[]> => {
  try {
    const sourceEvent = await Event.findByPk(sourceEventId, {
      include: [
        { model: EventTag, as: 'tags', through: { attributes: [] }, attributes: ['id'] },
        { model: EventDay, as: 'days', attributes: ['date_and_time'] }
      ]
    });
    if (!sourceEvent) { return []; }
    if (!sourceEvent.venue_city) { return []; }
    const sourceTags = ((sourceEvent as any).tags || []).map((t: any) => t.id) as number[];
    if (sourceTags.length < 2) { return []; }

    const city = sourceEvent.venue_city.trim().toLowerCase();

    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const candidates = await Event.findAll({
      where: {
        id: { [Op.ne]: sourceEventId },
        status: 'published',
        listed_on_ticketing: true,
        ticketing_enabled: true,
        [Op.and]: [
          literal(`LOWER(TRIM("Event"."venue_city")) = ${sequelize.escape(city)}`),
          literal(`("Event"."date_and_time" >= ${sequelize.escape(startOfToday)} OR EXISTS (SELECT 1 FROM event_day ed WHERE ed.event_id = "Event"."id" AND ed.date_and_time >= ${sequelize.escape(startOfToday)}))`)
        ]
      },
      include: [
        { model: EventTag, as: 'tags', through: { attributes: [] }, attributes: ['id', 'name'] },
        { model: EventDay, as: 'days', attributes: ['date_and_time'], required: false },
        { model: Brand, as: 'brand', attributes: ['id', 'brand_name'], where: { is_active: true }, required: true }
      ],
      order: [['date_and_time', 'ASC']]
    });

    const now = new Date();
    const results: any[] = [];

    for (const event of candidates) {
      const closeTime = resolveEventCloseTime(event as any);
      if (now > closeTime) { continue; }

      const eventTagIds = ((event as any).tags || []).map((t: any) => t.id) as number[];
      const overlap = eventTagIds.filter((id: number) => sourceTags.includes(id));
      if (overlap.length < 2) continue;

      results.push(event);
      if (results.length >= limit) break;
    }

    return results;
  } catch (err) {
    console.error('getRecommendedEventsForEvent error:', err);
    return [];
  }
};
