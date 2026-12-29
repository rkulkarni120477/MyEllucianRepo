# AWS production architecture (retired)

**Retired:** this document and the accompanying starter template describe the former Node.js, DynamoDB and Cognito architecture. They do not deploy the React, FastAPI and SQLite application. Do not deploy the template for the new application. A replacement production design, including authentication and durable SQLite storage, remains to be designed and reviewed.

```
Browser -> CloudFront (custom domain, TLS 1.2+)
             |- /*      -> private S3 bucket (app files)
             '- /api/*  -> API Gateway HTTP API -> Cognito token check -> Lambda -> DynamoDB
Corporate identity provider (SSO + MFA) -> Cognito
```

## Choices

| Need | Recommendation | Why |
|---|---|---|
| Hosting | S3 and CloudFront, in place of Amplify | The app is static files with no build. One address serves app and API, so no cross-origin setup is needed. Amplify Hosting is a fair choice if the team wants its branch previews. |
| Sign-in | Cognito with the corporate provider over SAML | Users keep one account. MFA is enforced at the corporate provider. Local passwords are not offered. |
| Roles | Cognito groups `administrator`, `contributor`, `viewer` | Checked in the API on every request. An account in no group gets nothing. |
| API | API Gateway HTTP API and one Lambda function | Cheap and simple at this scale |
| Data | DynamoDB, one table, keyed by collection and id | The dataset is small and read as whole collections. Version numbers stop simultaneous edits from overwriting each other. |
| When to change | Aurora PostgreSQL | Move if you need ad hoc reporting, CRM joins or tens of thousands of records |
| Schedule | EventBridge Scheduler and Step Functions | See [REFRESH-WORKFLOW.md](REFRESH-WORKFLOW.md). Not in the template. |

## Requirements

| Requirement | How it is met | In the template |
|---|---|---|
| Corporate SSO and MFA | SAML to Cognito, with MFA at the provider | Yes, needs your provider's metadata |
| Role-based access | Groups checked in `Legacy/api/core.mjs` | Yes |
| Encryption at rest | Customer-managed KMS key on DynamoDB. S3 default encryption for app files | Yes |
| Encryption in transit | TLS from browser to CloudFront and on to each service | Yes |
| Audit trail | Server-written history on each record, plus API logs kept for one year | Yes |
| AWS activity log | CloudTrail, set at account level | No |
| Backup | Point-in-time recovery, deletion protection in production, versioned S3 | Yes |
| Long-term backup copy | AWS Backup to a second account | No |
| Separate environments | One stack each for dev, staging and prod. Use separate AWS accounts | Yes, by parameter |
| Custom domain | CloudFront alias and certificate | Yes, needs your domain |
| Web firewall and alarms | AWS WAF, CloudWatch alarms | No |
| Least privilege | The function can read and write one table and cannot delete | Yes |

Restore a backup into a test table at least once before go-live, and agree how much data loss and downtime is acceptable.

## Migration steps

The previous deployment instructions have been withdrawn. Before deploying the new application, design and validate a replacement covering persistent SQLite storage, backups, authentication, authorization, security and operations.

## Work left for engineering

- **AI.** `Legacy/app/js/ai.js` calls Claude through Claude hosting. Add an API route that calls Claude from the server, and point `sample` at it. Until then, those buttons stay unavailable on AWS.
- **Names.** Imported history carries Claude user ids and will show "A team member". The API returns ids, not names, for other users. Add a small profile lookup.
- **Security headers.** Add a content security policy once the final font source is decided. Google Fonts is used today.
- **Pipeline.** Add CI that runs `npm test` and deploys to dev, then staging, then prod with approval.
- **Review.** Have security test sign-in and roles before real pipeline values are entered.
