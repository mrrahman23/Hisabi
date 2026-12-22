import { ConflictException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { and, asc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { DATABASE, type Db, newId, type RequestContext, type Tx, writeOutbox } from '@erp/platform';
import { type ScopeReach } from '@erp/authz';
import {
  type BranchInput, type CompanyInput, type LocationInfo, LocationInput, type OrgApi, type OrgSetupInput, OrgSetupInput as SetupSchema, OrgTopics,
  type UpdateBranchInput, type UpdateCompanyInput, type UpdateLocationInput,
} from '@erp/org-contracts';
import { branches, companies, locations } from './db/schema.js';

const strip = <T extends { tenantId: string }>({ tenantId: _t, ...r }: T) => r;

/** Companies, branches and locations. Also serves other modules through ORG_API. */
@Injectable()
export class OrgService implements OrgApi {
  constructor(@Inject(DATABASE) private readonly db: Db) {}

  /** The whole structure, for the admin screen and pickers. */
  tree(ctx: RequestContext) {
    return this.db.withTenant(ctx, async (tx) => {
      const cs = await tx.select().from(companies).orderBy(asc(companies.name));
      const bs = await tx.select().from(branches).orderBy(asc(branches.name));
      const ls = await tx.select().from(locations).orderBy(asc(locations.name));
      return cs.map((c) => ({
        ...strip(c),
        branches: bs.filter((b) => b.companyId === c.id).map((b) => ({ ...strip(b), locations: ls.filter((l) => l.branchId === b.id).map(strip) })),
      }));
    });
  }

  /**
   * The places a user can switch to: active companies, branches and locations their roles reach.
   * A place counts as `selectable` when the user's roles cover all of it; its parents are included
   * (not selectable) so the user sees where it sits.
   */
  places(ctx: RequestContext, reach: ScopeReach) {
    return this.db.withTenant(ctx, async (tx) => {
      const cs = (await tx.select().from(companies).orderBy(asc(companies.name))).filter((c) => c.isActive);
      const bs = (await tx.select().from(branches).orderBy(asc(branches.name))).filter((b) => b.isActive);
      const ls = (await tx.select().from(locations).orderBy(asc(locations.name))).filter((l) => l.isActive);
      const out = [];
      for (const c of cs) {
        const cAll = reach.all || reach.company.includes(c.id);
        const branchesOut = [];
        for (const b of bs.filter((x) => x.companyId === c.id)) {
          const bAll = cAll || reach.branch.includes(b.id);
          const locs = ls.filter((l) => l.branchId === b.id && (bAll || reach.location.includes(l.id)))
            .map((l) => ({ id: l.id, code: l.code, name: l.name, kind: l.kind, holdsStock: l.holdsStock }));
          if (bAll || locs.length) branchesOut.push({ id: b.id, code: b.code, name: b.name, selectable: bAll, locations: locs });
        }
        if (cAll || branchesOut.length) out.push({ id: c.id, code: c.code, name: c.name, selectable: cAll, branches: branchesOut });
      }
      return { all: reach.all, companies: out };
    });
  }

  setup(ctx: RequestContext, input: OrgSetupInput) {
    const v = SetupSchema.parse(input);
    return this.db.withTenant(ctx, (tx) => this.defaults(tx, ctx, v.companyName, v.branchName));
  }

  ensureDefault(ctx: RequestContext, input: { companyName: string }) {
    return this.db.withTenant(ctx, (tx) => this.defaults(tx, ctx, input.companyName, 'Head office'));
  }

  private async defaults(tx: Tx, ctx: RequestContext, companyName: string, branchName: string) {
    let [c] = await tx.select().from(companies).orderBy(asc(companies.createdAt)).limit(1);
    if (!c) {
      const row = { id: newId(), tenantId: ctx.tenantId, code: 'CO1', name: companyName, isActive: true };
      await tx.insert(companies).values(row);
      [c] = await tx.select().from(companies).where(eq(companies.id, row.id));
    }
    let [b] = await tx.select().from(branches).where(eq(branches.companyId, c!.id)).orderBy(asc(branches.createdAt)).limit(1);
    if (!b) {
      const row = { id: newId(), tenantId: ctx.tenantId, companyId: c!.id, code: 'HO', name: branchName, isActive: true };
      await tx.insert(branches).values(row);
      b = { ...row, address: null, phone: null, createdAt: new Date() };
    }
    return { companyId: c!.id, branchId: b.id };
  }

  /* ---------- companies ---------- */
  createCompany(ctx: RequestContext, input: CompanyInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const row = { id: newId(), tenantId: ctx.tenantId, ...input, isActive: true };
      await tx.insert(companies).values(row).catch(dup(`A company with code ${input.code} already exists`));
      return strip(row);
    });
  }
  updateCompany(ctx: RequestContext, id: string, input: UpdateCompanyInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const [row] = await tx.update(companies).set(input).where(eq(companies.id, id)).returning();
      if (!row) throw new NotFoundException('Company not found');
      return strip(row);
    });
  }

  /* ---------- branches ---------- */
  createBranch(ctx: RequestContext, input: BranchInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const [c] = await tx.select().from(companies).where(eq(companies.id, input.companyId));
      if (!c) throw new UnprocessableEntityException('Company not found');
      const row = { id: newId(), tenantId: ctx.tenantId, ...input, isActive: true };
      await tx.insert(branches).values(row).catch(dup(`A branch with code ${input.code} already exists`));
      return strip(row);
    });
  }
  updateBranch(ctx: RequestContext, id: string, input: UpdateBranchInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const [row] = await tx.update(branches).set(input).where(eq(branches.id, id)).returning();
      if (!row) throw new NotFoundException('Branch not found');
      return strip(row);
    });
  }

  /* ---------- locations ---------- */
  createLocation(ctx: RequestContext, input: LocationInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const v = LocationInput.parse(input);
      const [b] = await tx.select().from(branches).where(eq(branches.id, v.branchId));
      if (!b) throw new UnprocessableEntityException('Branch not found');
      const row = { id: v.id ?? newId(), tenantId: ctx.tenantId, branchId: v.branchId, code: v.code, name: v.name, kind: v.kind, holdsStock: v.holdsStock ?? v.kind !== 'office', address: v.address, isActive: true };
      await tx.insert(locations).values(row).catch(dup(`A location with code ${v.code} already exists`));
      await this.changed(tx, ctx, row.id);
      return (await this.infos(tx, { ids: [row.id] }))[0]!;
    });
  }
  updateLocation(ctx: RequestContext, id: string, input: UpdateLocationInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const [row] = await tx.update(locations).set(input).where(eq(locations.id, id)).returning();
      if (!row) throw new NotFoundException('Location not found');
      await this.changed(tx, ctx, id);
      return (await this.infos(tx, { ids: [id] }))[0]!;
    });
  }

  private changed(tx: Tx, ctx: RequestContext, locationId: string) {
    return writeOutbox(tx, 'org', { tenantId: ctx.tenantId, topic: OrgTopics.LocationChanged, payload: { locationId } });
  }

  /* ---------- ORG_API ---------- */
  companies(ctx: RequestContext) {
    return this.db.withTenant(ctx, async (tx) =>
      (await tx.select().from(companies).orderBy(asc(companies.createdAt), asc(companies.code))).map((c) => ({ id: c.id, code: c.code, name: c.name, isActive: c.isActive, legalName: c.legalName, taxId: c.taxId, address: c.address })));
  }

  branches(ctx: RequestContext) {
    return this.db.withTenant(ctx, async (tx) => {
      const cs = new Map((await tx.select().from(companies)).map((c) => [c.id, c]));
      return (await tx.select().from(branches).orderBy(asc(branches.createdAt), asc(branches.code))).map((b) => {
        const c = cs.get(b.companyId)!;
        return { id: b.id, code: b.code, name: b.name, isActive: b.isActive, companyId: c.id, companyCode: c.code, companyName: c.name };
      });
    });
  }

  locations(ctx: RequestContext, opts: { ids?: string[]; holdsStock?: boolean } = {}) {
    return this.db.withTenant(ctx, (tx) => this.infos(tx, opts));
  }

  ensureLocation(ctx: RequestContext, input: LocationInput) {
    return this.db.withTenant(ctx, async (tx) => {
      if (input.id) {
        const [have] = await this.infos(tx, { ids: [input.id] });
        if (have) return have;
      }
      const v = LocationInput.parse(input);
      let code = v.code;
      const [taken] = await tx.select({ id: locations.id }).from(locations).where(sql`lower(${locations.code}) = lower(${code})`);
      if (taken) code = `${code.slice(0, 24)}-${(v.id ?? newId()).slice(-4)}`;
      const row = { id: v.id ?? newId(), tenantId: ctx.tenantId, branchId: v.branchId, code, name: v.name, kind: v.kind, holdsStock: v.holdsStock ?? v.kind !== 'office', address: v.address, isActive: true };
      await tx.insert(locations).values(row);
      await this.changed(tx, ctx, row.id);
      return (await this.infos(tx, { ids: [row.id] }))[0]!;
    });
  }

  private async infos(tx: Tx, opts: { ids?: string[]; holdsStock?: boolean }): Promise<LocationInfo[]> {
    const where: SQL[] = [];
    if (opts.ids) {
      if (!opts.ids.length) return [];
      where.push(inArray(locations.id, opts.ids));
    }
    if (opts.holdsStock !== undefined) where.push(eq(locations.holdsStock, opts.holdsStock));
    const rows = await tx
      .select({ l: locations, b: branches, c: companies })
      .from(locations)
      .innerJoin(branches, eq(branches.id, locations.branchId))
      .innerJoin(companies, eq(companies.id, branches.companyId))
      .where(where.length ? and(...where) : undefined)
      .orderBy(asc(companies.name), asc(branches.name), asc(locations.name));
    return rows.map(({ l, b, c }) => ({
      id: l.id, code: l.code, name: l.name, kind: l.kind, holdsStock: l.holdsStock, isActive: l.isActive && b.isActive && c.isActive, address: l.address,
      branchId: b.id, branchCode: b.code, branchName: b.name, companyId: c.id, companyCode: c.code, companyName: c.name,
    }));
  }
}

function dup(message: string) {
  return (err: unknown) => {
    let e: unknown = err;
    for (let i = 0; i < 4 && e && typeof e === 'object'; i++) {
      if ((e as { code?: string }).code === '23505') throw new ConflictException(message);
      e = (e as { cause?: unknown }).cause;
    }
    throw err;
  };
}
