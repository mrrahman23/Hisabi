import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, InternalServerErrorException, Logger } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { toHttpError } from '@erp/platform';

/** Database errors become clean 4xx responses; anything unexpected is logged and returned as a bare 500. */
@Catch()
export class AppExceptionFilter extends BaseExceptionFilter implements ExceptionFilter {
  private readonly log = new Logger('Exceptions');

  override catch(exception: unknown, host: ArgumentsHost): void {
    if (exception instanceof HttpException) return super.catch(exception, host);
    const mapped = toHttpError(exception);
    if (mapped) return super.catch(mapped, host);
    this.log.error(exception instanceof Error ? exception.stack : String(exception));
    return super.catch(new InternalServerErrorException(), host);
  }
}
