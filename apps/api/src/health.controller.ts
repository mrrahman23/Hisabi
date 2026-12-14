import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { Public } from '@erp/authz/nest';
import { DATABASE, type Db } from '@erp/platform';

@Controller('health')
export class HealthController {
  constructor(@Inject(DATABASE) private readonly db: Db) {}

  @Get()
  @Public()
  async check() {
    try {
      await this.db.orm.execute(sql`select 1`);
      return { status: 'ok' };
    } catch {
      throw new ServiceUnavailableException({ status: 'db_unavailable' });
    }
  }
}
