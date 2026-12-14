// Mints a development token. Usage: pnpm dev:token <subject> [ttl, default 8h]
// Only accepted by the API when DEV_AUTH=true (which it refuses in production).
import { SignJWT } from 'jose';

if (process.env.NODE_ENV === 'production') throw new Error('Dev tokens are not available in production');
const secret = process.env.DEV_JWT_SECRET;
if (!secret || secret.length < 32) throw new Error('DEV_JWT_SECRET must be set (32+ chars)');
const [subject, ttl = '8h'] = process.argv.slice(2);
if (!subject) {
  console.error('usage: pnpm dev:token <subject> [ttl]');
  process.exit(1);
}
const token = await new SignJWT({})
  .setProtectedHeader({ alg: 'HS256' })
  .setSubject(subject)
  .setIssuer('erp-dev')
  .setAudience('erp-api')
  .setIssuedAt()
  .setExpirationTime(ttl)
  .sign(new TextEncoder().encode(secret));
process.stdout.write(token + '\n');
