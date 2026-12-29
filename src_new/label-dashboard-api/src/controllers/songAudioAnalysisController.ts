import { Request, Response } from 'express';
import { Song } from '../models';
import { dspToSongFields } from '../utils/audioFeatures';
import { generateSongSummaryBackground } from '../utils/songAI';

const DSP_NUMBERS = ['bpm', 'keyStrength', 'energy', 'danceability', 'dynamicComplexity', 'loudness'];
const MOODS = ['happy', 'sad', 'aggressive', 'relaxed', 'party'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidDsp(dsp: unknown): boolean {
  return isRecord(dsp)
    && DSP_NUMBERS.every(name => dsp[name] === undefined || Number.isFinite(dsp[name]))
    && ['key', 'scale'].every(name => dsp[name] === undefined || (typeof dsp[name] === 'string' && (dsp[name] as string).length <= 10));
}

function isValidMood(mood: unknown): boolean {
  return isRecord(mood) && MOODS.every(name => Number.isFinite(mood[name]) && (mood[name] as number) >= 0 && (mood[name] as number) <= 1);
}

/**
 * POST /api/system/song-audio-analysis — called by the song-audio-analysis Lambda.
 * The song is found by its MP3's S3 key, so results for a replaced master are never saved.
 */
export const saveSongAudioAnalysis = async (req: Request, res: Response) => {
  try {
    const { audio_file_mp3, dsp, mood } = req.body ?? {};
    if (typeof audio_file_mp3 !== 'string' || !audio_file_mp3 || (dsp === undefined && mood === undefined)
      || (dsp !== undefined && !isValidDsp(dsp)) || (mood !== undefined && !isValidMood(mood))) {
      return res.status(400).json({ error: 'Invalid analysis' });
    }

    const song = await Song.findOne({ where: { audio_file_mp3 } });
    if (!song) return res.status(404).json({ error: 'SONG_NOT_FOUND' }); // the Lambda checks for this text

    await song.update({
      ...(dsp ? dspToSongFields(dsp) : {}),
      ...(mood ? { audio_mood: Object.fromEntries(MOODS.map(name => [name, mood[name]])) } : {}),
    } as any);
    generateSongSummaryBackground(song.id);
    res.json({ song_id: song.id });
  } catch (error) {
    console.error('Save song audio analysis error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};
