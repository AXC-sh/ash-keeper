import { db } from './index.js';
import { banks, messageTypes, ignoreRules } from './schema.js';

// Idempotent — safe to re-run
const now = Date.now();

db.insert(banks).values({
  slug: 'example-bank',
  displayName: 'Example Bank',
  // Matches the typical Example Bank short-code sender format
  senderMatch: 'ExampleBank|EXAMPLEBANK|example-bank',
  createdAt: now,
}).onConflictDoNothing().run();

// Card purchase type — pattern derived from §17 example payload
// "A Trx using Card XXXX1234 for JOD 42.500 at SUPERMART"
db.insert(messageTypes).values({
  bankSlug: 'example-bank',
  name: 'Card purchase',
  pattern: String.raw`A Trx using Card XXXX(?<card>\d{4}) for (?<currency>[A-Z]{3}) (?<amount>[\d.,]+) at (?<merchant>.+)`,
  fieldMap: JSON.stringify({ card: 'card', currency: 'currency', amount: 'amount', merchant: null }),
  fromAccount: null,
  toAccount: null,
  cardResolvesSide: 'source',
  direction: 'withdrawal',
  autoApprove: false,
  sampleSms: 'A Trx using Card XXXX1234 for JOD 42.500 at SUPERMART',
  createdAt: now,
  updatedAt: now,
}).onConflictDoNothing().run();

// Ignore rule for promotional SMS
db.insert(ignoreRules).values({
  bankSlug: 'example-bank',
  pattern: 'loan offer|personal loan|apply now',
  note: 'Promotional loan offer SMS',
  createdAt: now,
}).run();

console.log('[seed] Example Bank + Card purchase type + ignore rule inserted.');
