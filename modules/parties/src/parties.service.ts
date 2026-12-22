import { ConflictException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { and, asc, count, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import { DATABASE, type Db, newId, type RequestContext, type Tx } from '@erp/platform';
import {
  type PartiesApi, type PartyGroupInfo, type PartyGroupInput, PartyGroupInput as GroupSchema, type PartyInfo, type PartyInput, PartyInput as PartySchema,
  type PartyKind, type PartyListQuery, type UpdatePartyGroupInput, type UpdatePartyInput, UpdatePartyInput as UpdateSchema,
} from '@erp/parties-contracts';
import { partyGroups, partyList } from './db/schema.js';

type GroupRow = typeof partyGroups.$inferSelect;
type PartyRow = typeof partyList.$inferSelect;

/** The groups every tenant starts with, so a first customer or supplier needs no setup. */
const STARTER_GROUPS: { code: string; name: string; kind: PartyKind; description: string }[] = [
  { code: 'CUST', name: 'Customers', kind: 'customer', description: 'Customers buying on account' },
  { code: 'SUPP', name: 'Suppliers', kind: 'supplier', description: 'Suppliers selling on account' },
];

const groupDto = ({ tenantId: _t, ...g }: GroupRow) => g;
const info = (p: PartyRow): PartyInfo => ({
  id: p.id, code: p.code, name: p.name, isCustomer: p.isCustomer, isSupplier: p.isSupplier, customerGroupId: p.customerGroupId, supplierGroupId: p.supplierGroupId,
  creditDays: p.creditDays, creditLimit: p.creditLimit === null ? null : Number(p.creditLimit).toFixed(2), vatCode: p.vatCode, vdsCode: p.vdsCode, tdsCode: p.tdsCode, taxId: p.taxId, isActive: p.isActive,
});

/** Customers, suppliers and their groups. Also serves other modules through PARTIES_API. */
@Injectable()
export class PartiesService implements PartiesApi {
  constructor(@Inject(DATABASE) private readonly db: Db) {}

  /* ------------------------------------------------------------------ groups */

  listGroups(ctx: RequestContext) {
    return this.db.withTenant(ctx, async (tx) => {
      const gs = await this.ensureGroups(tx, ctx);
      const used = await tx.execute<{ id: string; n: number }>(sql`
        select g.id, count(p.id)::int as n from parties.groups g
          left join parties.parties p on p.customer_group_id = g.id or p.supplier_group_id = g.id
         group by g.id`);
      const n = new Map(used.rows.map((r) => [r.id, r.n]));
      return gs.map((g) => ({ ...groupDto(g), partyCount: n.get(g.id) ?? 0 }));
    });
  }

  createGroup(ctx: RequestContext, input: PartyGroupInput) {
    const v = GroupSchema.parse(input);
    return this.db.withTenant(ctx, async (tx) => {
      await this.ensureGroups(tx, ctx);
      const [dup] = await tx.select({ id: partyGroups.id }).from(partyGroups).where(sql`lower(${partyGroups.code}) = lower(${v.code})`);
      if (dup) throw new ConflictException(`A group with code ${v.code} already exists`);
      const row = { id: newId(), tenantId: ctx.tenantId, code: v.code, name: v.name, kind: v.kind, description: v.description, sort: v.sort, isActive: true };
      await tx.insert(partyGroups).values(row);
      return { ...groupDto({ ...row, createdAt: new Date() }), partyCount: 0 };
    });
  }

  updateGroup(ctx: RequestContext, id: string, input: UpdatePartyGroupInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const g = await this.group(tx, id);
      if (input.isActive === false && g.isActive) {
        const [{ n }] = (await tx.select({ n: count() }).from(partyList)
          .where(and(eq(partyList.isActive, true), or(eq(partyList.customerGroupId, id), eq(partyList.supplierGroupId, id))))) as [{ n: number }];
        if (n) throw new ConflictException(`${n} active ${n === 1 ? 'party is' : 'parties are'} in ${g.name}; move them to another group first`);
      }
      const set = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
      if (Object.keys(set).length) await tx.update(partyGroups).set(set).where(eq(partyGroups.id, id));
      return groupDto(await this.group(tx, id));
    });
  }

  private async group(tx: Tx, id: string): Promise<GroupRow> {
    const [g] = await tx.select().from(partyGroups).where(eq(partyGroups.id, id));
    if (!g) throw new NotFoundException('Group not found');
    return g;
  }

  private async ensureGroups(tx: Tx, ctx: RequestContext): Promise<GroupRow[]> {
    const order = [asc(partyGroups.kind), asc(partyGroups.sort), asc(partyGroups.name)];
    const gs = await tx.select().from(partyGroups).orderBy(...order);
    if (gs.length) return gs;
    await tx.insert(partyGroups).values(STARTER_GROUPS.map((g, i) => ({ id: newId(), tenantId: ctx.tenantId, ...g, sort: i, isActive: true }))).onConflictDoNothing();
    return tx.select().from(partyGroups).orderBy(...order);
  }

  /* ------------------------------------------------------------------ parties */

  search(ctx: RequestContext, q: PartyListQuery) {
    return this.db.withTenant(ctx, async (tx) => {
      const conds: SQL[] = [];
      if (q.status !== 'all') conds.push(eq(partyList.isActive, q.status === 'active'));
      if (q.kind === 'customer') conds.push(eq(partyList.isCustomer, true));
      if (q.kind === 'supplier') conds.push(eq(partyList.isSupplier, true));
      if (q.groupId) conds.push(or(eq(partyList.customerGroupId, q.groupId), eq(partyList.supplierGroupId, q.groupId))!);
      if (q.search) {
        const s = `%${q.search.toLowerCase().replace(/[%_\\]/g, '\\$&')}%`;
        conds.push(sql`(lower(${partyList.name}) like ${s} or lower(${partyList.code}) like ${s} or lower(coalesce(${partyList.nameLocal}, '')) like ${s}
          or coalesce(${partyList.phone}, '') like ${s} or lower(coalesce(${partyList.taxId}, '')) like ${s} or lower(coalesce(${partyList.contactName}, '')) like ${s})`);
      }
      const where = conds.length ? and(...conds) : undefined;
      const [total] = await tx.select({ n: count() }).from(partyList).where(where);
      const rows = await tx.select().from(partyList).where(where).orderBy(asc(partyList.name)).limit(q.limit).offset(q.offset);
      const names = await this.groupNames(tx);
      return { total: total?.n ?? 0, items: rows.map((p) => this.present(p, names)) };
    });
  }

  getOne(ctx: RequestContext, id: string) {
    return this.db.withTenant(ctx, async (tx) => this.present(await this.load(tx, id), await this.groupNames(tx)));
  }

  create(ctx: RequestContext, input: PartyInput) {
    const v = PartySchema.parse(input);
    return this.db.withTenant(ctx, async (tx) => {
      const gs = await this.ensureGroups(tx, ctx);
      const customerGroupId = v.isCustomer ? this.pickGroup(gs, 'customer', v.customerGroupId) : null;
      const supplierGroupId = v.isSupplier ? this.pickGroup(gs, 'supplier', v.supplierGroupId) : null;
      const code = v.code ?? (await this.nextCode(tx, v.isCustomer && v.isSupplier ? 'P' : v.isCustomer ? 'C' : 'S'));
      const [dup] = await tx.select({ id: partyList.id }).from(partyList).where(sql`lower(${partyList.code}) = lower(${code})`);
      if (dup) throw new ConflictException(`Code ${code} is already used`);
      const id = newId();
      await tx.insert(partyList).values({
        id, tenantId: ctx.tenantId, code, name: v.name, nameLocal: v.nameLocal, isCustomer: v.isCustomer, isSupplier: v.isSupplier, customerGroupId, supplierGroupId,
        contactName: v.contactName, phone: v.phone, email: v.email, address: v.address, city: v.city, taxId: v.taxId,
        creditDays: v.creditDays, creditLimit: v.creditLimit, vatCode: v.vatCode, vdsCode: v.vdsCode, tdsCode: v.tdsCode, notes: v.notes, isActive: true,
      });
      return this.present(await this.load(tx, id), await this.groupNames(tx));
    });
  }

  update(ctx: RequestContext, id: string, input: UpdatePartyInput) {
    const v = UpdateSchema.parse(input);
    return this.db.withTenant(ctx, async (tx) => {
      const p = await this.load(tx, id);
      const gs = await this.ensureGroups(tx, ctx);
      const isCustomer = v.isCustomer ?? p.isCustomer;
      const isSupplier = v.isSupplier ?? p.isSupplier;
      if (!isCustomer && !isSupplier) throw new UnprocessableEntityException('A party is a customer, a supplier or both');
      const customerGroupId = isCustomer ? this.pickGroup(gs, 'customer', v.customerGroupId ?? p.customerGroupId) : null;
      const supplierGroupId = isSupplier ? this.pickGroup(gs, 'supplier', v.supplierGroupId ?? p.supplierGroupId) : null;
      const { customerGroupId: _c, supplierGroupId: _s, ...rest } = v;
      const set = Object.fromEntries(Object.entries(rest).filter(([, x]) => x !== undefined));
      await tx.update(partyList).set({ ...set, isCustomer, isSupplier, customerGroupId, supplierGroupId, updatedAt: new Date() }).where(eq(partyList.id, id));
      return this.present(await this.load(tx, id), await this.groupNames(tx));
    });
  }

  /** The group asked for (it must be of the right kind and active when newly chosen), else the first of that kind. */
  private pickGroup(gs: GroupRow[], kind: PartyKind, id: string | null | undefined): string {
    if (id) {
      const g = gs.find((x) => x.id === id);
      if (!g) throw new UnprocessableEntityException(`That ${kind} group does not exist`);
      if (g.kind !== kind) throw new UnprocessableEntityException(`${g.name} is a ${g.kind} group, not a ${kind} group`);
      return g.id;
    }
    const first = gs.find((g) => g.kind === kind && g.isActive);
    if (!first) throw new UnprocessableEntityException(`Add a ${kind} group first`);
    return first.id;
  }

  private async nextCode(tx: Tx, prefix: string): Promise<string> {
    const r = await tx.execute<{ n: number | null }>(sql`
      select max(substring(code from ${`^${prefix}-(\\d+)$`})::int) as n from parties.parties where code ~ ${`^${prefix}-\\d+$`}`);
    return `${prefix}-${String((r.rows[0]?.n ?? 0) + 1).padStart(4, '0')}`;
  }

  private async load(tx: Tx, id: string): Promise<PartyRow> {
    const [p] = await tx.select().from(partyList).where(eq(partyList.id, id));
    if (!p) throw new NotFoundException('Party not found');
    return p;
  }

  private async groupNames(tx: Tx) {
    return new Map((await tx.select({ id: partyGroups.id, name: partyGroups.name }).from(partyGroups)).map((g) => [g.id, g.name]));
  }

  private present({ tenantId: _t, ...p }: PartyRow, names: Map<string, string>) {
    return {
      ...p,
      creditLimit: p.creditLimit === null ? null : Number(p.creditLimit).toFixed(2),
      customerGroupName: p.customerGroupId ? names.get(p.customerGroupId) ?? null : null,
      supplierGroupName: p.supplierGroupId ? names.get(p.supplierGroupId) ?? null : null,
    };
  }

  /* ------------------------------------------------------------------ PARTIES_API */

  get(ctx: RequestContext, ids: string[]): Promise<PartyInfo[]> {
    const unique = [...new Set(ids)].filter(Boolean);
    if (!unique.length) return Promise.resolve([]);
    return this.db.withTenant(ctx, async (tx) => (await tx.select().from(partyList).where(inArray(partyList.id, unique))).map(info));
  }

  list(ctx: RequestContext, opts: { kind?: PartyKind } = {}): Promise<PartyInfo[]> {
    return this.db.withTenant(ctx, async (tx) => {
      const where = opts.kind === 'customer' ? eq(partyList.isCustomer, true) : opts.kind === 'supplier' ? eq(partyList.isSupplier, true) : undefined;
      return (await tx.select().from(partyList).where(where).orderBy(asc(partyList.name))).map(info);
    });
  }

  groups(ctx: RequestContext): Promise<PartyGroupInfo[]> {
    return this.db.withTenant(ctx, async (tx) => (await this.ensureGroups(tx, ctx)).map((g) => ({ id: g.id, code: g.code, name: g.name, kind: g.kind, sort: g.sort, isActive: g.isActive })));
  }
}
