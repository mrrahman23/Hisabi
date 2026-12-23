import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import helmet from 'helmet';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ENV, type Env } from '@erp/platform';
import { AppModule } from './app.module.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: false });
  const env = app.get<Env>(ENV);
  const web = webApp(process.env.WEB_DIST);

  app.use(helmet(web ? { contentSecurityPolicy: { directives: { scriptSrc: ["'self'", ...web.inlineHashes] } } } : {}));
  app.enableCors({
    origin: env.CORS_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean),
    credentials: false,
    allowedHeaders: ['Authorization', 'Content-Type', 'X-Request-Id', 'X-Tenant-Id', 'Idempotency-Key'],
    exposedHeaders: ['X-Request-Id'],
  });
  app.enableShutdownHooks();
  // Behind a load balancer, trust exactly one proxy hop for req.ip.
  app.getHttpAdapter().getInstance().set('trust proxy', 1);

  if (web) {
    // One-server hosting (e.g. cPanel): the built web app from the same origin, so its /v1 calls need no proxy.
    app.useStaticAssets(web.dir, { index: false, maxAge: '1h', setHeaders: (res, path) => { if (/sw\.js$|index\.html$/.test(path)) res.setHeader('Cache-Control', 'no-cache'); } });
    app.use((req: { method: string; path: string }, res: { setHeader(k: string, v: string): void; send(b: string): void }, next: () => void) => {
      if (req.method !== 'GET' || /^\/(v1|dev|health)(\/|$)/.test(req.path) || /\.[a-z0-9]+$/i.test(req.path)) return next();
      res.setHeader('Cache-Control', 'no-cache');
      res.send(web.index); // client-side routes
    });
  }

  await app.listen(env.PORT);
  const log = new Logger('Bootstrap');
  log.log(`API listening on http://localhost:${env.PORT}`);
  if (env.DEV_AUTH) log.warn('DEV_AUTH is ON: development tokens are accepted. Never enable this in production.');
}

/** The built web app at WEB_DIST, with CSP hashes for its inline scripts (the theme is set before first paint). */
function webApp(dir: string | undefined) {
  if (!dir) return null;
  const root = resolve(dir);
  const file = join(root, 'index.html');
  if (!existsSync(file)) throw new Error(`WEB_DIST: no index.html in ${root}`);
  const index = readFileSync(file, 'utf8');
  const inlineHashes = [...index.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)]
    .map((m) => `'sha256-${createHash('sha256').update(m[1] ?? '').digest('base64')}'`);
  return { dir: root, index, inlineHashes };
}

void bootstrap();
