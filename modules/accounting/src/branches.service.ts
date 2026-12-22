import { ForbiddenException, Inject, Injectable, UnprocessableEntityException } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { type AppAbility, canOn } from '@erp/authz';
import type { RequestContext } from '@erp/platform';
import { type BranchInfo, ORG_API, type OrgApi } from '@erp/org-contracts';
import type { Book } from './books.service.js';

/** A branch id no role is ever given for: a check against it passes only for company-wide (or wider) rights. */
const ANY_BRANCH = '00000000-0000-0000-0000-000000000000';

/**
 * Branches of a book's company, and which of them a user's role reaches. Books belong to a company;
 * journals and their lines to a branch of it. A role given for a branch sees and enters only that
 * branch; a role for the company or the whole organization sees all of them.
 */
@Injectable()
export class BranchesService {
  constructor(@Inject(ORG_API) private readonly org: OrgApi) {}

  /** The company's branches, head office first. */
  async of(ctx: RequestContext, book: Book): Promise<BranchInfo[]> {
    if (!book.companyId) return [];
    return (await this.org.branches(ctx)).filter((b) => b.companyId === book.companyId);
  }

  /** Branch ids this permission reaches in the book's company; null = all of them. */
  async allowed(ctx: RequestContext, ability: AppAbility, permission: string, book: Book): Promise<string[] | null> {
    if (canOn(ability, permission, { company_id: book.companyId, branch_id: ANY_BRANCH })) return null;
    return (await this.of(ctx, book)).filter((b) => canOn(ability, permission, { company_id: book.companyId, branch_id: b.id })).map((b) => b.id);
  }

  /**
   * The branches a read covers: the one asked for (which must be allowed), else every allowed one.
   * null = the whole book. Refused when the user has no branch of this company at all.
   */
  async scope(ctx: RequestContext, ability: AppAbility, permission: string, book: Book, requested?: string | null): Promise<string[] | null> {
    const allowed = await this.allowed(ctx, ability, permission, book);
    if (allowed && !allowed.length) throw new ForbiddenException("You have no access to this company's books");
    if (!requested) return allowed;
    if (!(await this.of(ctx, book)).some((b) => b.id === requested)) throw new UnprocessableEntityException('That branch is not part of this company');
    if (allowed && !allowed.includes(requested)) throw new ForbiddenException('You have no access to that branch');
    return [requested];
  }

  /**
   * The branch a new entry goes to: the one asked for, else the user's only branch, else the head office.
   * The user must be allowed to make entries there.
   */
  async forEntry(ctx: RequestContext, ability: AppAbility | null, book: Book, requested?: string | null): Promise<string | null> {
    const branches = await this.of(ctx, book);
    if (!branches.length) return null;
    let id = requested ?? null;
    if (id && !branches.some((b) => b.id === id)) throw new UnprocessableEntityException('That branch is not part of this company');
    if (!id && ability) {
      const mine = await this.allowed(ctx, ability, 'accounting.journal:create', book);
      if (mine?.length === 1) id = mine[0]!;
    }
    id ??= branches.find((b) => b.isActive)?.id ?? branches[0]!.id;
    if (ability && !canOn(ability, 'accounting.journal:create', { company_id: book.companyId, branch_id: id })) {
      throw new ForbiddenException('You cannot make entries for that branch');
    }
    return id;
  }

  /** `alias.branch_id` within the scope (no condition for the whole book). */
  static filter(alias: string, ids: string[] | null): SQL {
    if (!ids) return sql`true`;
    if (!ids.length) return sql`false`;
    return sql`${sql.raw(alias)}.branch_id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`;
  }
}
