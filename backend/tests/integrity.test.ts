import { describe, it, expect, afterAll } from 'vitest';
import request from 'supertest';
import { app } from '../src/server.js';
import { db } from '../src/config/db.js';

describe.skipIf(!process.env.TEST_DATABASE_URL)('financial integrity', () => {
  afterAll(() => db.$disconnect());

  it('reverses a payment once and keeps the signed ledger immutable', async () => {
    const agent = request.agent(app);
    const csrf = (await agent.get('/api/v1/auth/csrf')).body.csrf;
    const login = await agent.post('/api/v1/auth/login').set('x-csrf-token', csrf)
      .send({ phone: '01700000000', password: process.env.DEMO_PASSWORD });
    expect(login.status).toBe(200);
    const periodId = (await agent.get('/api/v1/periods')).body[0].id;
    const memberId = (await agent.get('/api/v1/members')).body[0].id;
    const payment = await agent.post('/api/v1/payments').set('x-csrf-token', csrf)
      .send({ periodId, memberId, category: 'RENT', amount: '10.00', paidAt: '2026-11-05', method: 'cash' });
    expect(payment.status).toBe(201);
    const reversal = await agent.post(`/api/v1/payments/${payment.body.id}/reverse`).set('x-csrf-token', csrf)
      .send({ reason: 'Incorrect payment claim' });
    expect(reversal.status).toBe(200);
    expect(reversal.body.status).toBe('REVERSED');
    const again = await agent.post(`/api/v1/payments/${payment.body.id}/reverse`).set('x-csrf-token', csrf)
      .send({ reason: 'Incorrect payment claim' });
    expect(again.status).toBe(400);
    const entries = await db.ledgerEntry.findMany({ where: { sourceKey: { in: [`payment:${payment.body.id}`, `payment-reversal:${payment.body.id}`] } } });
    expect(entries).toHaveLength(2);
    expect(entries[0].amountPaisa + entries[1].amountPaisa).toBe(0n);
    await expect(db.ledgerEntry.update({ where: { id: entries[0].id }, data: { reason: 'Changed' } })).rejects.toThrow();
  });

  it('rejects a refund larger than the member credit', async () => {
    const agent = request.agent(app);
    const csrf = (await agent.get('/api/v1/auth/csrf')).body.csrf;
    await agent.post('/api/v1/auth/login').set('x-csrf-token', csrf)
      .send({ phone: '01700000000', password: process.env.DEMO_PASSWORD });
    const periodId = (await agent.get('/api/v1/periods')).body[0].id;
    const memberId = (await agent.get('/api/v1/members')).body[0].id;
    const result = await agent.post('/api/v1/refunds').set('x-csrf-token', csrf)
      .send({ periodId, memberId, category: 'RENT', amount: '999999.00', reason: 'Test over refund' });
    expect(result.status).toBe(400);
  });

  it('records a late payment in an open month without changing its actual date', async () => {
    const agent = request.agent(app);
    const csrf = (await agent.get('/api/v1/auth/csrf')).body.csrf;
    await agent.post('/api/v1/auth/login').set('x-csrf-token', csrf)
      .send({ phone: '01700000000', password: process.env.DEMO_PASSWORD });
    const periodId = (await agent.get('/api/v1/periods')).body[0].id;
    const memberId = (await agent.get('/api/v1/members')).body[0].id;
    const result = await agent.post('/api/v1/payments').set('x-csrf-token', csrf)
      .send({ periodId, memberId, category: 'RENT', amount: '10.00', paidAt: '2026-12-01', method: 'cash' });
    expect(result.status).toBe(201);
    expect(result.body.periodId).toBe(periodId);
    expect(result.body.paidAt.slice(0, 10)).toBe('2026-12-01');
  });

  it('reconciles member-day utilities and hides other allocations from members', async () => {
    const manager = request.agent(app);
    const csrf = (await manager.get('/api/v1/auth/csrf')).body.csrf;
    await manager.post('/api/v1/auth/login').set('x-csrf-token', csrf)
      .send({ phone: '01700000000', password: process.env.DEMO_PASSWORD });
    const periodId = (await manager.get('/api/v1/periods')).body[0].id;
    const members = (await manager.get('/api/v1/members')).body;
    const categories = (await manager.get('/api/v1/utility-categories')).body;
    const managerId = members.find((m: { user: { phone: string } }) => m.user.phone === '01700000000').id;
    const memberId = members.find((m: { user: { phone: string } }) => m.user.phone === '01700000001').id;
    const posted = await manager.post('/api/v1/utilities').set('x-csrf-token', csrf)
      .send({ periodId, categoryId: categories[0].id, amount: '10.01', method: 'memberDays', memberIds: [managerId, memberId] });
    expect(posted.status).toBe(201);
    const rows = await db.utilityAllocation.findMany({ where: { billId: posted.body.id } });
    expect(rows).toHaveLength(2);
    expect(rows.reduce((sum, row) => sum + row.amountPaisa, 0n)).toBe(1001n);

    const member = request.agent(app);
    const memberCsrf = (await member.get('/api/v1/auth/csrf')).body.csrf;
    await member.post('/api/v1/auth/login').set('x-csrf-token', memberCsrf)
      .send({ phone: '01700000001', password: process.env.DEMO_PASSWORD });
    const visible = (await member.get('/api/v1/utilities')).body.find((bill: { id: string }) => bill.id === posted.body.id);
    expect(visible.allocations).toHaveLength(1);
    expect(visible.allocations[0].memberId).toBe(memberId);
    expect(visible).not.toHaveProperty('amountPaisa');
    expect(visible).not.toHaveProperty('note');
    expect((await member.get('/api/v1/ledger').query({ memberId: managerId })).status).toBe(403);
    const rooms = (await member.get('/api/v1/rooms')).body;
    expect(rooms.every((room: { assignments: { memberId: string }[] }) => room.assignments.every(assignment => assignment.memberId === memberId))).toBe(true);
    expect(rooms.every((room: object) => !('rents' in room))).toBe(true);
  });

  it('rejects a grocery item whose price does not match its line total', async () => {
    const agent = request.agent(app);
    const csrf = (await agent.get('/api/v1/auth/csrf')).body.csrf;
    await agent.post('/api/v1/auth/login').set('x-csrf-token', csrf)
      .send({ phone: '01700000000', password: process.env.DEMO_PASSWORD });
    const periodId = (await agent.get('/api/v1/periods')).body[0].id;
    const result = await agent.post('/api/v1/bazar/purchases').set('x-csrf-token', csrf)
      .send({ periodId, date: '2026-11-05', funding: 'PERSONAL', items: [{ name: 'Rice', quantity: '2', unit: 'kg', unitPrice: '10.00', total: '19.99' }] });
    expect(result.status).toBe(400);
    expect(result.body.error).toMatch(/total/i);
  });

  it('creates a member with a one-time password and lets that member change it', async () => {
    const manager = request.agent(app);
    const csrf = (await manager.get('/api/v1/auth/csrf')).body.csrf;
    await manager.post('/api/v1/auth/login').set('x-csrf-token', csrf)
      .send({ phone: '01700000000', password: process.env.DEMO_PASSWORD });
    const periodId = (await manager.get('/api/v1/periods')).body[0].id;
    const phone = `018${Date.now().toString().slice(-8)}`;
    const created = await manager.post('/api/v1/members').set('x-csrf-token', csrf)
      .send({ periodId, name: 'New test member', phone, joinedAt: '2026-11-20' });
    expect(created.status).toBe(201);
    expect(created.body.initialPassword.length).toBeGreaterThanOrEqual(12);

    const member = request.agent(app);
    const memberCsrf = (await member.get('/api/v1/auth/csrf')).body.csrf;
    expect((await member.post('/api/v1/auth/login').set('x-csrf-token', memberCsrf)
      .send({ phone, password: created.body.initialPassword })).status).toBe(200);
    expect((await member.post('/api/v1/auth/password').set('x-csrf-token', memberCsrf)
      .send({ currentPassword: created.body.initialPassword, newPassword: 'new-local-test-password-2026' })).status).toBe(200);
    const fresh = request.agent(app);
    const freshCsrf = (await fresh.get('/api/v1/auth/csrf')).body.csrf;
    expect((await fresh.post('/api/v1/auth/login').set('x-csrf-token', freshCsrf)
      .send({ phone, password: created.body.initialPassword })).status).toBe(401);
    expect((await fresh.post('/api/v1/auth/login').set('x-csrf-token', freshCsrf)
      .send({ phone, password: 'new-local-test-password-2026' })).status).toBe(200);
  });
});
