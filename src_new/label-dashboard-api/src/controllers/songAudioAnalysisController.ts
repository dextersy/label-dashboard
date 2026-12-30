import { Request, Response } from 'express';
import { Op } from 'sequelize';
import { Song } from '../models';
import { generateSongSummaryBackground } from '../utils/songAI';

const MOODS = ['happy', 'sad', 'aggressive', 'relaxed', 'party'];
const MAX_SONGS = 1000;

function isValidMood(mood: any): mood is Record<string, number> {
  return typeof mood === 'object' && mood !== null
    && MOODS.every(name => Number.isFinite(mood[name]) && mood[name] >= 0 && mood[name] <= 1);
}

/**
 * GET /api/system/songs-without-mood — MP3s (S3 keys) for the song-audio-analysis Lambda, newest songs first.
 */
export const getSongsWithoutMood = async (_req: Request, res: Response) => {
  try {
    const songs = await Song.findAll({
      where: { audio_mood: null, audio_file_mp3: { [Op.and]: [{ [Op.not]: null }, { [Op.ne]: '' }] } } as any,
      attributes: ['audio_file_mp3'],
      order: [['id', 'DESC']],
      limit: MAX_SONGS,
    });
    res.json({ audio_files: [...new Set(songs.map(song => song.audio_file_mp3))] });
  } catch (error) {
    console.error('Get songs without mood error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * POST /api/system/song-mood — called by the song-audio-analysis Lambda.
 * The song is found by its MP3's S3 key, so results for a replaced master are never saved.
 */
export const saveSongMood = async (req: Request, res: Response) => {
  try {
    const { audio_file_mp3, mood } = req.body ?? {};
    if (typeof audio_file_mp3 !== 'string' || !audio_file_mp3 || !isValidMood(mood)) {
      return res.status(400).json({ error: 'Invalid mood' });
    }

    const songs = await Song.findAll({ where: { audio_file_mp3 } });
    if (songs.length === 0) return res.status(404).json({ error: 'SONG_NOT_FOUND' }); // the Lambda checks for this text

    const audio_mood = Object.fromEntries(MOODS.map(name => [name, mood[name]]));
    for (const song of songs) {
      await song.update({ audio_mood });
      generateSongSummaryBackground(song.id); // the summary describes the mood
    }
    res.json({ song_ids: songs.map(song => song.id) });
  } catch (error) {
    console.error('Save song mood error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};
