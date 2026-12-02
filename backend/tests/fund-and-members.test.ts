import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import argon2 from 'argon2';
import { app } from '../src/server.js';
import { db } from '../src/config/db.js';

describe.skipIf(!process.env.TEST_DATABASE_URL)('fund liabilities and member access', () => {
  afterAll(() => db.$disconnect());

  it('posts top-up cash once, keeps a separate liability, and repays from an open month', async () => {
    const mess = await db.mess.create({ data: { name: 'Fund test mess' } });
    const phone = `016${Date.now().toString().slice(-8)}`;
    const user = await db.user.create({ data: { phone, name: 'Fund manager', passwordHash: await argon2.hash('local-test-password-2026') } });
    const manager = await db.membership.create({ data: { messId: mess.id, userId: user.id, role: 'MANAGER', joinedAt: new Date('2026-01-01') } });
    const period = await db.period.create({ data: { messId: mess.id, month: new Date('2026-11-01') } });
    const agent = request.agent(app);
    const csrf = (await agent.get('/api/v1/auth/csrf')).body.csrf;
    expect((await agent.post('/api/v1/auth/login').set('x-csrf-token', csrf).send({ phone, password: 'local-test-password-2026' })).status).toBe(200);
    const posted = await agent.post('/api/v1/fund/top-ups').set('x-csrf-token', csrf).send({ periodId: period.id, ownerMemberId: manager.id, amount: '20.00', reason: 'Opening grocery cash loan' });
    expect(posted.status).toBe(201);
    const balance = await agent.get('/api/v1/fund/reconciliation');
    expect(balance.body.availableCashPaisa).toBe('20.00');
    expect(balance.body.outstandingTopUpLiabilityPaisa).toBe('20.00');
    const repaid = await agent.post(`/api/v1/fund/top-ups/${posted.body.id}/repay`).set('x-csrf-token', csrf).send({ periodId: period.id, amount: '5.00', reason: 'Partial repayment' });
    expect(repaid.status).toBe(200);
    const later = await agent.get('/api/v1/fund/reconciliation');
    expect(later.body.availableCashPaisa).toBe('15.00');
    expect(later.body.outstandingTopUpLiabilityPaisa).toBe('15.00');
    expect((await agent.post(`/api/v1/fund/top-ups/${posted.body.id}/repay`).set('x-csrf-token', csrf).send({ periodId: period.id, amount: '16.00', reason: 'Too much repayment' })).status).toBe(400);

    const memberPhone = `015${Date.now().toString().slice(-8)}`;
    const memberUser = await db.user.create({ data: { phone: memberPhone, name: 'Fund member', passwordHash: await argon2.hash('old-local-password-2026') } });
    const member = await db.membership.create({ data: { messId: mess.id, userId: memberUser.id, joinedAt: new Date('2026-01-01') } });
    const reset = await agent.post(`/api/v1/members/${member.id}/reset-password`).set('x-csrf-token', csrf).send({ periodId: period.id, reason: 'Member requested reset' });
    expect(reset.status).toBe(200);
    const memberAgent = request.agent(app);
    const memberCsrf = (await memberAgent.get('/api/v1/auth/csrf')).body.csrf;
    expect((await memberAgent.post('/api/v1/auth/login').set('x-csrf-token', memberCsrf).send({ phone: memberPhone, password: 'old-local-password-2026' })).status).toBe(401);
    expect((await memberAgent.post('/api/v1/auth/login').set('x-csrf-token', memberCsrf).send({ phone: memberPhone, password: reset.body.temporaryPassword })).status).toBe(200);
    expect((await memberAgent.get('/api/v1/fund/reconciliation')).status).toBe(403);
    const status = await agent.post(`/api/v1/members/${member.id}/status`).set('x-csrf-token', csrf).send({ periodId: period.id, status: 'FORMER', effectiveAt: '2026-11-20', reason: 'Member moved away' });
    expect(status.status).toBe(200);
    expect((await memberAgent.get('/api/v1/auth/me')).status).toBe(401);
    expect((await agent.get(`/api/v1/members/${member.id}/history`)).body).toHaveLength(1);
  });
});
