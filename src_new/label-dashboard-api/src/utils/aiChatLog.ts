import { literal, Op } from 'sequelize';
import { AiChatLog, Brand } from '../models';

export const MAX_PAIRS = 200; // per brand. Also stated in the chat's notice and the privacy policy.
// The notice that users must have accepted. Raise it when what is kept changes, together with the one in ai-chat.service.ts.
export const NOTICE_VERSION = 2;

// Phone, account and card numbers: 9 or more digits, also in groups such as 0917-123-4567 or 0917.123.4567.
// Not amounts (commas between digits, or 1 or 2 decimals). Dates have fewer digits.
const LONG_NUMBER = /(?<!\d|\d[.,])\+?\d(?:(?:[\s()\-\u2010-\u2015\u2212]{0,3}|\.(?=\d{3}|\d{2}\.\d))\d){8,}(?!\d|[.,]\d)/g;

/** Removes what points to the user. Other names, such as artists, stay, because questions are about them. */
export function anonymize(text: string, user: any, brandName = ''): string {
  let result = text
    .replace(/[^\s@<>()"']+@[^\s@<>()"']+\.[a-z]{2,}/gi, '[email]')
    .replace(LONG_NUMBER, '[number]');

  const replaceWord = (word: string | null | undefined, replacement: string) => {
    const trimmed = (word || '').trim();
    if (trimmed.length < 2) return;
    const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    result = result.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'giu'), replacement);
  };
  replaceWord(brandName, '[label]');
  replaceWord([user.first_name, user.last_name].filter(Boolean).join(' '), '[user]');
  for (const name of [user.username, user.first_name, user.last_name]) replaceWord(name, '[user]');
  // People also use one part of a longer name. Parts such as "de" are too common to replace.
  for (const part of `${user.first_name || ''} ${user.last_name || ''}`.split(/[\s-]+/)) {
    if (part.length > 2) replaceWord(part, '[user]');
  }
  return result;
}

/** Reads the full answer from the chat's server-sent events. Returns null if the reply was cut off. */
export function readAnswer(events: string): string | null {
  let answer = '';
  let done = false;
  for (const line of events.split('\n\n')) {
    if (!line.startsWith('data: ')) continue;
    const event = JSON.parse(line.substring(6));
    if (event.type === 'text') answer += event.content;
    else if (event.type === 'error') answer += `${answer ? '\n\n' : ''}[Error] ${event.content}`;
    else if (event.type === 'navigate') answer += `\n\n[Link to ${event.path}]`;
    else if (event.type === 'done') done = true;
  }
  return done ? answer.trim() : null;
}

async function save(question: string, answer: string, user: any): Promise<void> {
  const brand = await Brand.findByPk(user.brand_id, { attributes: ['id', 'brand_name'] });
  const saved = await AiChatLog.create({
    brand_id: user.brand_id,
    logged_on: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' }),
    question: anonymize(question.trim(), user, brand?.brand_name),
    answer: anonymize(answer, user, brand?.brand_name),
  });
  // Only the day is known, so within the oldest day it is random which ones go
  const extra = await AiChatLog.findAll({
    attributes: ['id'],
    where: { brand_id: user.brand_id, id: { [Op.ne]: saved.id } },
    order: [['logged_on', 'DESC'], literal('random()')],
    offset: MAX_PAIRS - 1,
  });
  if (extra.length) await AiChatLog.destroy({ where: { id: extra.map(row => row.id) } });
}

let lastSave: Promise<void> = Promise.resolve();

/** Saves a question and answer without who asked, and keeps only the brand's latest ones. */
export function logChat(question: string, events: string, user: any): void {
  // One at a time, or two that finish together would each remove entries to make room for both
  lastSave = lastSave.then(async () => {
    const answer = readAnswer(events);
    if (answer) await save(question, answer, user);
  }).catch(error => {
    // Not the text or the user
    console.error('Could not save to the AI chat log:', error.message);
  });
}
