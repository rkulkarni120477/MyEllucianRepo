// AWS Lambda entry point for an API Gateway HTTP API with a Cognito JWT authorizer.
// The AWS SDK v3 is part of the Node.js Lambda runtime. The table name comes from the environment; there are no credentials here.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { handle, roleOf } from './core.mjs';

const db = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
const TableName = process.env.TABLE;
const strip = ({ coll, ...r }) => r;

const repo = {
  async list(coll) {
    const rows = []; let ExclusiveStartKey;
    do {
      const r = await db.send(new QueryCommand({ TableName, KeyConditionExpression: 'coll = :c', ExpressionAttributeValues: { ':c': coll }, ExclusiveStartKey }));
      rows.push(...r.Items.map(strip)); ExclusiveStartKey = r.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return rows;
  },
  async get(coll, id) { const r = await db.send(new GetCommand({ TableName, Key: { coll, id }, ConsistentRead: true })); return r.Item ? strip(r.Item) : null; },
  async put(coll, id, record, expected) {
    try {
      await db.send(new PutCommand({
        TableName, Item: { ...record, coll, id, version: expected + 1 },
        ...(expected ? { ConditionExpression: '#v = :v', ExpressionAttributeNames: { '#v': 'version' }, ExpressionAttributeValues: { ':v': expected } } : { ConditionExpression: 'attribute_not_exists(id)' }),
      }));
    } catch (e) { if (e.name === 'ConditionalCheckFailedException') throw { conflict: true }; throw e; }
  },
};

export async function handler(event) {
  const send = (statusCode, body) => ({ statusCode, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }, body: JSON.stringify(body) });
  try {
    const claims = event.requestContext.authorizer?.jwt?.claims || {};
    const user = { id: claims.sub, name: claims.name || claims.username || '', role: roleOf(claims['cognito:groups']) };
    const [coll, id] = event.rawPath.replace(/^\/api/, '').split('/').filter(Boolean).map(decodeURIComponent);
    let body = null;
    if (event.body) { try { body = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString() : event.body); } catch { return send(400, { error: 'The request is not valid JSON.' }); } }
    const r = await handle({ method: event.requestContext.http.method, coll, id, body, user }, repo);
    console.log(JSON.stringify({ user: user.id, role: user.role, method: event.requestContext.http.method, coll, id, status: r.status }));
    return send(r.status, r.body);
  } catch (e) { console.error(e); return send(500, { error: 'Something went wrong.' }); }
}
