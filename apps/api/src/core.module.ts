import { Global, Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { DATABASE, Db, ENV, type Env, EVENT_BUS, InProcessEventBus, loadEnv } from '@erp/platform';

/** Process-wide infrastructure: config, database pool, event bus. */
@Global()
@Module({
  providers: [
    { provide: ENV, useFactory: () => loadEnv() },
    { provide: DATABASE, inject: [ENV], useFactory: (env: Env) => new Db(env.DATABASE_URL) },
    { provide: EVENT_BUS, useValue: new InProcessEventBus() },
  ],
  exports: [ENV, DATABASE, EVENT_BUS],
})
export class CoreModule implements OnApplicationShutdown {
  constructor(@Inject(DATABASE) private readonly db: Db) {}

  async onApplicationShutdown(): Promise<void> {
    await this.db.close();
  }
}
