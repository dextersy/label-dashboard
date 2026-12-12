/**
 * Local test runner — invoke the Lambda handler directly with a mock event.
 *
 * Usage:
 *   npm run test:local
 *
 * Required .env variables in this directory:
 *   API_BASE_URL=http://localhost:3000
 *   API_USERNAME=<system user email>
 *   API_PASSWORD=<system user password>
 *   FROM_EMAIL=noreply@example.com
 *   SMTP_HOST=smtp.example.com
 *   SMTP_PORT=587
 *   SMTP_USER=user
 *   SMTP_PASS=pass
 */

import dotenv from 'dotenv';
dotenv.config();

import { handler } from './index';

const mockEvent = {
  version: '0',
  id: 'local-test',
  'detail-type': 'Scheduled Event',
  source: 'aws.events',
  account: '000000000000',
  time: new Date().toISOString(),
  region: 'us-east-1',
  resources: [],
  detail: {},
} as any;

(async () => {
  console.log('Running product sync checker locally…\n');
  const result = await handler(mockEvent, {} as any, () => {});
  console.log('\nResult:', JSON.stringify(result, null, 2));
})();
