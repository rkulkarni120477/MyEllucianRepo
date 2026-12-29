// Loads data/seed.json, or a backup downloaded from the app's Guide page, into the DynamoDB table.
// Usage: npm install --no-save @aws-sdk/client-dynamodb @aws-sdk/lib-dynamodb
//        TABLE=<TableName output> node infra/import.mjs data/seed.json
// Uses your AWS sign-in from the environment. Existing records are skipped, never overwritten.
import { readFileSync } from 'node:fs';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
const data = JSON.parse(readFileSync(process.argv[2], 'utf8')), db = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
let added = 0, skipped = 0;
for (const coll of ['developments', 'opportunities', 'proposals', 'reviews', 'briefs']) for (const r of data[coll] || []) {
  try { await db.send(new PutCommand({ TableName: process.env.TABLE, Item: { ...r, coll, version: 1 }, ConditionExpression: 'attribute_not_exists(id)' })); added++; }
  catch (e) { if (e.name !== 'ConditionalCheckFailedException') throw e; skipped++; }
}
console.log(`${added} added, ${skipped} already there`);
