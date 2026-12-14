import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import helmet from 'helmet';
import { ENV, type Env } from '@erp/platform';
import { AppModule } from './app.module.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: false });
  const env = app.get<Env>(ENV);

  app.use(helmet());
  app.enableCors({
    origin: env.CORS_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean),
    credentials: false,
    allowedHeaders: ['Authorization', 'Content-Type', 'X-Request-Id', 'X-Tenant-Id', 'Idempotency-Key'],
    exposedHeaders: ['X-Request-Id'],
  });
  app.enableShutdownHooks();
  // Behind a load balancer, trust exactly one proxy hop for req.ip.
  app.getHttpAdapter().getInstance().set('trust proxy', 1);

  await app.listen(env.PORT);
  const log = new Logger('Bootstrap');
  log.log(`API listening on http://localhost:${env.PORT}`);
  if (env.DEV_AUTH) log.warn('DEV_AUTH is ON: development tokens are accepted. Never enable this in production.');
}

void bootstrap();
