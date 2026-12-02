import { describe, it, expect, afterAll } from 'vitest';
import request from 'supertest';
import argon2 from 'argon2';
import { app } from '../src/server.js';
import { db } from '../src/config/db.js';

describe.skipIf(!process.env.TEST_DATABASE_URL)('period lifecycle', () => {
  afterAll(() => db.$disconnect());

  it('assigns vacancy, closes, and reopens without rewriting posted entries', async () => {
    const phone = `019${Date.now().toString().slice(-8)}`;
    const mess = await db.mess.create({ data: { name: 'Lifecycle test mess' } });
    const user = await db.user.create({ data: { phone, name: 'Test manager', passwordHash: await argon2.hash('local-test-password-2026') } });
    const member = await db.membership.create({ data: { messId: mess.id, userId: user.id, role: 'MANAGER', joinedAt: new Date('2026-01-01') } });
    const period = await db.period.create({ data: { messId: mess.id, month: new Date('2026-11-01') } });
    const room = await db.room.create({ data: { messId: mess.id, name: 'Test room' } });
    await db.flatRent.create({ data: { messId: mess.id, effectiveMonth: period.month, amountPaisa: 10000n } });
    await db.roomRent.create({ data: { roomId: room.id, effectiveMonth: period.month, amountPaisa: 10000n } });
    await db.roomAssignment.create({ data: { roomId: room.id, memberId: member.id, startAt: new Date('2026-11-15') } });

    const agent = request.agent(app);
    const csrf = (await agent.get('/api/v1/auth/csrf')).body.csrf;
    expect((await agent.post('/api/v1/auth/login').set('x-csrf-token', csrf).send({ phone, password: 'local-test-password-2026' })).status).toBe(200);
    const preview = await agent.get('/api/v1/rent/preview').query({ periodId: period.id });
    expect(preview.status).toBe(200);
    expect(preview.body.vacant).toBe(true);
    const posted = await agent.post('/api/v1/rent/post').set('x-csrf-token', csrf).send({
      periodId: period.id,
      vacancyAllocations: [{ roomId: room.id, memberId: member.id, amount: preview.body.rooms[0].vacantCostPaisa, reason: 'Manager covers vacant days' }]
    });
    expect(posted.status).toBe(201);
    expect((posted.body as { amountPaisa: string }[]).reduce((sum, entry) => sum + Number(entry.amountPaisa), 0)).toBe(-100);
    expect((await agent.post('/api/v1/meal/summary').set('x-csrf-token', csrf).send({
      periodId: period.id, memberId: member.id, breakfast: 0, lunch: 0, dinner: 0
    })).status).toBe(200);
    expect((await agent.post('/api/v1/meal/settings').set('x-csrf-token', csrf).send({
      periodId: period.id, mode: 'DETAILED', breakfastHalf: true, confirmTransition: true
    })).status).toBe(200);
    expect((await agent.post('/api/v1/meal/daily').set('x-csrf-token', csrf).send({
      periodId: period.id, memberId: member.id, date: '2026-11-15', breakfast: 0, lunch: 0, dinner: 0
    })).status).toBe(200);
    expect((await agent.post('/api/v1/meal/settings').set('x-csrf-token', csrf).send({
      periodId: period.id, mode: 'SUMMARY', breakfastHalf: true, confirmTransition: true
    })).status).toBe(200);
    expect(await db.mealSummary.count({ where: { periodId: period.id, memberId: member.id } })).toBe(1);
    const revised = await db.period.findUniqueOrThrow({ where: { id: period.id } });
    expect((await agent.post(`/api/v1/periods/${period.id}/confirm-calculation`).set('x-csrf-token', csrf).send({ revision: revised.revision })).status).toBe(200);
    expect((await agent.post(`/api/v1/periods/${period.id}/close`).set('x-csrf-token', csrf).send({})).status).toBe(200);
    expect((await agent.post(`/api/v1/periods/${period.id}/reopen`).set('x-csrf-token', csrf).send({ reason: 'Reviewing a correction' })).status).toBe(200);
    const reopened = await db.period.findUniqueOrThrow({ where: { id: period.id } });
    expect(reopened.status).toBe('OPEN');
    expect((await agent.post(`/api/v1/periods/${period.id}/confirm-calculation`).set('x-csrf-token', csrf).send({ revision: reopened.revision })).status).toBe(200);
    expect((await agent.post(`/api/v1/periods/${period.id}/close`).set('x-csrf-token', csrf).send({})).status).toBe(200);
    expect(await db.ledgerEntry.count({ where: { periodId: period.id, kind: { in: ['RENT_CHARGE', 'VACANCY_CHARGE'] } } })).toBe(2);
    expect(await db.statement.count({ where: { periodId: period.id } })).toBe(6);
  });
});
