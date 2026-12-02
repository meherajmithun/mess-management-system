import express from 'express';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import argon2 from 'argon2';
import { createHash } from 'node:crypto';
import { z, ZodError } from 'zod';
import { Prisma } from '@prisma/client';
import { db } from './config/db.js';
import { auth, csrf, hash, manager, token } from './middleware/auth.js';
import { allocate, date, daysInMonth, formatHalfUnits, formatPaisa, monthDate, paisa } from './accounting/money.js';
import {calculateRoomRent} from './accounting/rent.js';

export const app = express();
app.disable('x-powered-by');
app.use(express.json({limit:'1mb'})); app.use(cookieParser());
app.use('/api/v1/auth/login',rateLimit({windowMs:15*60*1000,limit:10,standardHeaders:'draft-8',legacyHeaders:false}));
const api = express.Router();
const wrap = (fn: express.RequestHandler): express.RequestHandler => (req,res,next)=>Promise.resolve(fn(req,res,next)).catch(next);
const amount = z.string().regex(/^(0|[1-9]\d*)(\.\d{1,2})?$/);
const positive = amount.refine(v=>paisa(v)>0n);
const quantity = z.string().regex(/^(0|[1-9]\d*)(\.\d{1,3})?$/).refine(v=>{const [whole,fraction='']=v.split('.');return BigInt(whole)*1000n+BigInt(fraction.padEnd(3,'0'))>0n;});
const quantityMilli = (value:string) => {const [whole,fraction='']=value.split('.');return BigInt(whole)*1000n+BigInt(fraction.padEnd(3,'0'));};
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const normalizePhone = (value:string) => {const digits=value.replace(/\D/g,'');const local=digits.startsWith('880')?`0${digits.slice(3)}`:digits;if(!/^01[3-9]\d{8}$/.test(local))throw new Error('Enter a valid Bangladesh mobile number');return local;};
const audit = async (tx:any, actor:any, action:string, entity:string, entityId:string, reason?:string) => tx.auditLog.create({data:{messId:actor.messId,actorId:actor.userId,action,entity,entityId,reason}});
const periodFor = async (tx:any,id:string,messId:string) => { const p=await tx.period.findFirst({where:{id,messId}}); if(!p) throw new Error('Period not found'); if(p.status!=='OPEN') throw new Error('Period is not open'); return p; };
const inPeriod = (value:string, month:Date) => { const parsed=date(value); if(value.slice(0,7)!==month.toISOString().slice(0,7)) throw new Error('Date is outside the accounting period'); return parsed; };
const memberFor = async (tx:any,id:string,messId:string,when?:Date) => { const m=await tx.membership.findFirst({where:{id,messId}}); if(!m||(!when&&m.status!=='ACTIVE')||(when&&(m.joinedAt>when||(m.leftAt&&m.leftAt<when)))) throw new Error('Member is not active on this date'); return m; };
const assertPeriodEditable = async (tx:any,messId:string,month:Date) => { const used=await tx.period.findFirst({where:{messId,month:{gte:month},OR:[{status:'CLOSED'},{ledger:{some:{kind:'RENT_CHARGE'}}}]}}); if(used) throw new Error('Rent is already posted for this configuration'); };
const assertMealComplete = async (tx:any,period:{id:string;month:Date;mealMode:string},messId:string) => {
  const first=period.month,last=new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth()+1,0));
  const members=await tx.membership.findMany({where:{messId,joinedAt:{lte:last},OR:[{leftAt:null},{leftAt:{gte:first}}]}});
  if(period.mealMode==='SUMMARY'){
    const rows=await tx.mealSummary.findMany({where:{periodId:period.id}});
    if(members.some((m:{id:string})=>!rows.some((r:{memberId:string})=>r.memberId===m.id)))throw new Error('Meal summary is incomplete');
  }else{
    const rows=await tx.dailyMeal.findMany({where:{periodId:period.id}});
    for(const member of members){
      const start=member.joinedAt>first?member.joinedAt:first;
      const end=member.leftAt&&member.leftAt<last?member.leftAt:last;
      for(let time=start.getTime();time<=end.getTime();time+=86400000){
        const row=rows.find((r:{memberId:string;date:Date})=>r.memberId===member.id&&r.date.getTime()===time);
        if(!row||row.breakfast===null||row.lunch===null||row.dinner===null)throw new Error('Daily meals are incomplete');
      }
    }
  }
};
const fundBalance = async (tx:any,messId:string) => (await tx.fundEntry.findMany({where:{messId},select:{amountPaisa:true}})).reduce((s:bigint,e:any)=>s+e.amountPaisa,0n);
const safe = (v:any):any => JSON.parse(JSON.stringify(v,(_k,x)=>typeof x==='bigint'?formatPaisa(x):x));

api.get('/health',(_req,res)=>res.json({ok:true}));
api.get('/auth/csrf',(_req,res)=>{const t=token();res.cookie('csrf',t,{sameSite:'lax',secure:process.env.NODE_ENV==='production',path:'/'}).json({csrf:t});});
api.post('/auth/login',csrf,wrap(async(req,res)=>{
  const {phone,password}=z.object({phone:z.string().min(8),password:z.string().min(1)}).parse(req.body);
  const user=await db.user.findUnique({where:{phone:normalizePhone(phone)}});
  if(!user || !user.active || !await argon2.verify(user.passwordHash,password)) return res.status(401).json({error:'Invalid credentials'});
  const raw=token(); await db.session.create({data:{tokenHash:hash(raw),userId:user.id,expiresAt:new Date(Date.now()+7*86400000)}});
  res.cookie('sid',raw,{httpOnly:true,sameSite:'lax',secure:process.env.NODE_ENV==='production',path:'/',maxAge:7*86400000}).json({ok:true});
}));
api.use(auth); api.use(csrf);
api.get('/auth/me',wrap(async(req,res)=>res.json({actor:req.actor})));
api.post('/auth/logout',wrap(async(req,res)=>{await db.session.deleteMany({where:{tokenHash:hash(req.cookies.sid)}});res.clearCookie('sid').clearCookie('csrf').json({ok:true});}));
api.post('/auth/password',wrap(async(req,res)=>{
  const a=req.actor!;const v=z.object({currentPassword:z.string().min(1),newPassword:z.string().min(12).max(200)}).parse(req.body);
  const user=await db.user.findUniqueOrThrow({where:{id:a.userId}});
  if(!await argon2.verify(user.passwordHash,v.currentPassword))return res.status(403).json({error:'Current password is incorrect'});
  await db.$transaction(async tx=>{
    await tx.user.update({where:{id:a.userId},data:{passwordHash:await argon2.hash(v.newPassword,{type:argon2.argon2id})}});
    await tx.session.deleteMany({where:{userId:a.userId,tokenHash:{not:hash(req.cookies.sid)}}});
    await audit(tx,a,'auth.password.change','User',a.userId);
  });
  res.json({ok:true});
}));
api.patch('/auth/profile',wrap(async(req,res)=>{
  const a=req.actor!;
  const v=z.object({periodId:z.string().uuid(),name:z.string().trim().min(2).max(100),locale:z.enum(['en','bn'])}).parse(req.body);
  const result=await db.$transaction(async tx=>{
    await periodFor(tx,v.periodId,a.messId);
    const user=await tx.user.update({where:{id:a.userId},data:{name:v.name,locale:v.locale}});
    await audit(tx,a,'profile.update','User',user.id);
    return {name:user.name,locale:user.locale};
  });
  res.json(result);
}));
api.get('/overview',wrap(async(req,res)=>{
  const a=req.actor!; const periods=await db.period.findMany({where:{messId:a.messId},orderBy:{month:'desc'},take:12});
  const memberFilter=a.role==='MANAGER'?{}:{memberId:a.memberId};
  const entries=await db.ledgerEntry.findMany({where:{member:{messId:a.messId},...memberFilter}});
  const balances=Object.fromEntries(['RENT','UTILITY','MEAL'].map(c=>[c,formatPaisa(entries.filter(e=>e.category===c).reduce((s,e)=>s+e.amountPaisa,0n))]));
  const pending=a.role==='MANAGER'?await db.payment.count({where:{period:{messId:a.messId},status:'PENDING'}}):await db.payment.count({where:{memberId:a.memberId,status:'PENDING'}});
  const fund=a.role==='MANAGER'?formatPaisa(await fundBalance(db,a.messId)):undefined;
  const advances=a.role==='MANAGER'?await db.advance.findMany({where:{period:{messId:a.messId}}}):[];
  res.json(safe({periods,balances,pending,fund,outstandingAdvances:advances.reduce((s,x)=>s+x.issuedPaisa-x.spentPaisa-x.returnedPaisa,0n)}));
}));
api.get('/members',wrap(async(req,res)=>{const a=req.actor!;if(a.role!=='MANAGER') return res.status(403).json({error:'Manager access required'});res.json(await db.membership.findMany({where:{messId:a.messId},include:{user:{select:{name:true,phone:true}},assignments:{include:{room:true}}}}));}));
api.post('/members',manager,wrap(async(req,res)=>{
  const a=req.actor!;const v=z.object({periodId:z.string().uuid(),name:z.string().trim().min(2).max(100),phone:z.string().min(8),joinedAt:isoDate}).parse(req.body);
  const phone=normalizePhone(v.phone),initialPassword=token();
  const member=await db.$transaction(async tx=>{
    const period=await periodFor(tx,v.periodId,a.messId);
    inPeriod(v.joinedAt,period.month);
    if(await tx.user.findUnique({where:{phone}}))throw new Error('Phone number is already registered');
    const user=await tx.user.create({data:{name:v.name,phone,passwordHash:await argon2.hash(initialPassword,{type:argon2.argon2id})}});
    const membership=await tx.membership.create({data:{messId:a.messId,userId:user.id,joinedAt:date(v.joinedAt),role:'MEMBER'}});
    await audit(tx,a,'member.create','Membership',membership.id);
    return{membershipId:membership.id,name:user.name,phone:user.phone};
  });
  res.setHeader('Cache-Control','no-store').status(201).json({...member,initialPassword});
}));
api.get('/members/:id/history',manager,wrap(async(req,res)=>{
  const a=req.actor!,id=String(req.params.id);
  if(!await db.membership.findFirst({where:{id,messId:a.messId}}))return res.status(404).json({error:'Member not found'});
  res.json(await db.memberStatusEvent.findMany({where:{memberId:id},orderBy:{createdAt:'asc'}}));
}));
api.post('/members/:id/status',manager,wrap(async(req,res)=>{
  const a=req.actor!;
  const v=z.object({periodId:z.string().uuid(),status:z.enum(['INACTIVE','FORMER']),effectiveAt:isoDate,reason:z.string().trim().min(3).max(500)}).parse(req.body);
  const result=await db.$transaction(async tx=>{
    const period=await periodFor(tx,v.periodId,a.messId);
    inPeriod(v.effectiveAt,period.month);
    const m=await tx.membership.findFirst({where:{id:String(req.params.id),messId:a.messId}});
    if(!m||m.status!=='ACTIVE')throw new Error('Active member not found');
    if(m.role==='MANAGER')throw new Error('Manager account cannot be deactivated here');
    const effective=date(v.effectiveAt);
    if(effective<=m.joinedAt)throw new Error('Status date must follow joining date');
    const lastActive=new Date(effective.getTime()-86400000);
    const future=await tx.roomAssignment.count({where:{memberId:m.id,OR:[{endAt:null},{endAt:{gte:effective}}]}});
    if(future)throw new Error('End future room assignments before changing member status');
    const row=await tx.membership.update({where:{id:m.id},data:{status:v.status,leftAt:lastActive}});
    await tx.memberStatusEvent.create({data:{memberId:m.id,periodId:period.id,previousStatus:m.status,status:v.status,effectiveAt:effective,reason:v.reason,actorId:a.userId}});
    await tx.session.deleteMany({where:{userId:m.userId}});
    await audit(tx,a,'member.status','Membership',m.id,v.reason);
    return row;
  },{isolationLevel:'Serializable'});
  res.json(result);
}));
api.post('/members/:id/reset-password',manager,wrap(async(req,res)=>{
  const a=req.actor!;
  const v=z.object({periodId:z.string().uuid(),reason:z.string().trim().min(3).max(500)}).parse(req.body);
  const temporaryPassword=token();
  const result=await db.$transaction(async tx=>{
    await periodFor(tx,v.periodId,a.messId);
    const m=await tx.membership.findFirst({where:{id:String(req.params.id),messId:a.messId,status:'ACTIVE'}});
    if(!m)throw new Error('Active member not found');
    if(m.role==='MANAGER')throw new Error('Manager password must be changed from their own account');
    await tx.user.update({where:{id:m.userId},data:{passwordHash:await argon2.hash(temporaryPassword,{type:argon2.argon2id})}});
    await tx.session.deleteMany({where:{userId:m.userId}});
    await audit(tx,a,'member.password.reset','Membership',m.id,v.reason);
    return {memberId:m.id,temporaryPassword};
  });
  res.setHeader('Cache-Control','no-store').json(result);
}));
api.get('/periods',wrap(async(req,res)=>{res.json(await db.period.findMany({where:{messId:req.actor!.messId},orderBy:{month:'desc'}}));}));
api.post('/periods',manager,wrap(async(req,res)=>{const {month}=z.object({month:z.string().regex(/^\d{4}-\d{2}$/)}).parse(req.body);const p=await db.period.create({data:{messId:req.actor!.messId,month:monthDate(month)}});res.status(201).json(p);}));
api.get('/payments',wrap(async(req,res)=>{const a=req.actor!; const rows=await db.payment.findMany({where:{period:{messId:a.messId},...(a.role==='MEMBER'?{memberId:a.memberId}:{})},include:{member:{include:{user:{select:{name:true}}}}},orderBy:{createdAt:'desc'}});res.json(safe(rows));}));
api.post('/payments',wrap(async(req,res)=>{
  const a=req.actor!;const v=z.object({periodId:z.string().uuid(),memberId:z.string().uuid().optional(),category:z.enum(['RENT','UTILITY','MEAL']),amount:positive,paidAt:isoDate,method:z.enum(['cash','bKash','Nagad','bank','other']),reference:z.string().max(200).optional()}).parse(req.body);
  const memberId=a.role==='MANAGER'?(v.memberId||a.memberId):a.memberId;
  const row=await db.$transaction(async tx=>{await periodFor(tx,v.periodId,a.messId); const m=await tx.membership.findFirst({where:{id:memberId,messId:a.messId}});if(!m) throw new Error('Member not found');
    const p=await tx.payment.create({data:{periodId:v.periodId,memberId,category:v.category,amountPaisa:paisa(v.amount),paidAt:date(v.paidAt),method:v.method,reference:v.reference,submittedById:a.userId,status:a.role==='MANAGER'?'APPROVED':'PENDING',reviewedById:a.role==='MANAGER'?a.userId:undefined}});
    if(a.role==='MANAGER') {await tx.ledgerEntry.create({data:{periodId:v.periodId,memberId,category:v.category,amountPaisa:p.amountPaisa,kind:'PAYMENT',sourceKey:`payment:${p.id}`}});if(v.category==='MEAL') await tx.fundEntry.create({data:{messId:a.messId,periodId:v.periodId,amountPaisa:p.amountPaisa,kind:'DEPOSIT',sourceKey:`payment:${p.id}`}});}
    await audit(tx,a,'payment.submit','Payment',p.id);return p;});res.status(201).json(safe(row));
}));
api.post('/payments/:id/review',manager,wrap(async(req,res)=>{const a=req.actor!;const {approve,reason}=z.object({approve:z.boolean(),reason:z.string().optional()}).parse(req.body);const row=await db.$transaction(async tx=>{const p=await tx.payment.findFirst({where:{id:String(req.params.id),period:{messId:a.messId}}});if(!p||p.status!=='PENDING') throw new Error('Payment is not pending');await periodFor(tx,p.periodId,a.messId);const updated=await tx.payment.update({where:{id:p.id},data:{status:approve?'APPROVED':'REJECTED',reviewedById:a.userId,reviewReason:reason}});if(approve){await tx.ledgerEntry.create({data:{periodId:p.periodId,memberId:p.memberId,category:p.category,amountPaisa:p.amountPaisa,kind:'PAYMENT',sourceKey:`payment:${p.id}`}});if(p.category==='MEAL') await tx.fundEntry.create({data:{messId:a.messId,periodId:p.periodId,amountPaisa:p.amountPaisa,kind:'DEPOSIT',sourceKey:`payment:${p.id}`}});}await audit(tx,a,'payment.review','Payment',p.id,reason);return updated;});res.json(safe(row));}));
api.get('/statements',wrap(async(req,res)=>{const a=req.actor!;res.json(safe(await db.statement.findMany({where:{period:{messId:a.messId},...(a.role==='MEMBER'?{memberId:a.memberId}:{})},include:{member:{include:{user:{select:{name:true}}}},period:true},orderBy:{period:{month:'desc'}}})));}));
api.get('/ledger',wrap(async(req,res)=>{
  const a=req.actor!;
  const query=z.object({periodId:z.string().uuid().optional(),memberId:z.string().uuid().optional(),category:z.enum(['RENT','UTILITY','MEAL']).optional(),limit:z.coerce.number().int().min(1).max(200).default(100)}).parse(req.query);
  if(a.role==='MEMBER'&&query.memberId&&query.memberId!==a.memberId)return res.status(403).json({error:'Own finances only'});
  const rows=await db.ledgerEntry.findMany({where:{period:{messId:a.messId},memberId:a.role==='MEMBER'?a.memberId:query.memberId,periodId:query.periodId,category:query.category},orderBy:{createdAt:'desc'},take:query.limit});
  res.json(safe(rows));
}));
api.get('/statements.csv',wrap(async(req,res)=>{
  const a=req.actor!;
  const query=z.object({periodId:z.string().uuid().optional()}).parse(req.query);
  const rows=await db.statement.findMany({where:{period:{messId:a.messId},periodId:query.periodId,...(a.role==='MEMBER'?{memberId:a.memberId}:{})},include:{period:true,member:{include:{user:{select:{name:true}}}}},orderBy:{period:{month:'desc'}}});
  const cell=(value:string)=>`"${(/^[=+\-@]/.test(value)?"'":'')+value.replaceAll('"','""')}"`;
  const lines=[['Month','Member','Category','Opening','Payments','Charges','Adjustments','Closing'],...rows.map(row=>[row.period.month.toISOString().slice(0,7),row.member.user.name,row.category,formatPaisa(row.openingPaisa),formatPaisa(row.paymentsPaisa),formatPaisa(row.chargesPaisa),formatPaisa(row.adjustmentsPaisa),formatPaisa(row.closingPaisa)])];
  res.setHeader('Content-Type','text/csv; charset=utf-8').setHeader('Content-Disposition','attachment; filename="messledger-statements.csv"').send('\uFEFF'+lines.map(line=>line.map(cell).join(',')).join('\r\n'));
}));
api.get('/audit',manager,wrap(async(req,res)=>res.json(await db.auditLog.findMany({where:{messId:req.actor!.messId},orderBy:{createdAt:'desc'},take:100}))));
api.get('/rooms',wrap(async(req,res)=>{const a=req.actor!;res.json(safe(await db.room.findMany({where:{messId:a.messId,...(a.role==='MEMBER'?{assignments:{some:{memberId:a.memberId}}}:{})},include:{rents:a.role==='MANAGER',assignments:{where:a.role==='MEMBER'?{memberId:a.memberId}:undefined,include:{member:{include:{user:{select:{name:true}}}}}}}})));}));
async function rentPreview(periodId:string,messId:string,client:Prisma.TransactionClient|typeof db=db){const p=await client.period.findFirst({where:{id:periodId,messId}});if(!p)throw new Error('Period not found');const rooms=await client.room.findMany({where:{messId,active:true},include:{rents:{where:{effectiveMonth:{lte:p.month}},orderBy:{effectiveMonth:'desc'},take:1},assignments:true}});const flat=await client.flatRent.findFirst({where:{messId,effectiveMonth:{lte:p.month}},orderBy:{effectiveMonth:'desc'}});if(!flat)throw new Error('Flat rent must be configured');if(rooms.some(r=>!r.rents.length))throw new Error('Room rent missing');const roomTotal=rooms.reduce((s,r)=>s+r.rents[0].amountPaisa,0n);if(roomTotal!==flat.amountPaisa)throw new Error('Room rents do not reconcile to flat rent');const results=rooms.map(r=>{const rent=calculateRoomRent(p.month,r.rents[0].amountPaisa,r.assignments);return{roomId:r.id,roomName:r.name,...rent,vacantCostPaisa:rent.monthlyRentPaisa-rent.allocations.reduce((sum,x)=>sum+x.amountPaisa,0n)};});return{period:p,flatRentPaisa:flat.amountPaisa,rooms:results,vacant:results.some(r=>r.vacantDays.length>0),posted:!!await client.ledgerEntry.count({where:{periodId:p.id,kind:{in:['RENT_CHARGE','VACANCY_CHARGE']}}})};}
api.get('/rent/preview',manager,wrap(async(req,res)=>res.json(safe(await rentPreview(String(req.query.periodId||''),req.actor!.messId)))));
api.post('/rent/post',manager,wrap(async(req,res)=>{
  const a=req.actor!;
  const v=z.object({
    periodId:z.string().uuid(),
    vacancyAllocations:z.array(z.object({
      roomId:z.string().uuid(),memberId:z.string().uuid(),amount:positive,
      reason:z.string().trim().min(3).max(500)
    })).default([])
  }).parse(req.body);
  const result=await db.$transaction(async tx=>{
    await periodFor(tx,v.periodId,a.messId);
    const preview=await rentPreview(v.periodId,a.messId,tx);
    if(await tx.ledgerEntry.count({where:{periodId:v.periodId,kind:{in:['RENT_CHARGE','VACANCY_CHARGE']}}}))throw new Error('Rent already posted');
    const posted=[];
    for(const room of preview.rooms){
      const vacantCost=room.monthlyRentPaisa-room.allocations.reduce((sum,x)=>sum+x.amountPaisa,0n);
      const assigned=v.vacancyAllocations.filter(x=>x.roomId===room.roomId);
      if(assigned.reduce((sum,x)=>sum+paisa(x.amount),0n)!==vacantCost)throw new Error('Vacant room cost must be assigned exactly');
      if(new Set(assigned.map(x=>x.memberId)).size!==assigned.length)throw new Error('Duplicate vacancy allocation');
      for(const allocation of room.allocations){
        if(!await tx.membership.findFirst({where:{id:allocation.memberId,messId:a.messId}}))throw new Error('Invalid rent member');
        posted.push(await tx.ledgerEntry.create({data:{periodId:v.periodId,memberId:allocation.memberId,category:'RENT',amountPaisa:-allocation.amountPaisa,kind:'RENT_CHARGE',sourceKey:`rent:${v.periodId}:${room.roomId}:${allocation.memberId}`}}));
      }
      for(const allocation of assigned){
        if(!await tx.membership.findFirst({where:{id:allocation.memberId,messId:a.messId}}))throw new Error('Invalid rent member');
        posted.push(await tx.ledgerEntry.create({data:{periodId:v.periodId,memberId:allocation.memberId,category:'RENT',amountPaisa:-paisa(allocation.amount),kind:'VACANCY_CHARGE',sourceKey:`vacancy:${v.periodId}:${room.roomId}:${allocation.memberId}`,reason:allocation.reason}}));
      }
    }
    await audit(tx,a,'rent.post','Period',v.periodId);
    return posted;
  },{isolationLevel:'Serializable'});
  res.status(201).json(safe(result));
}));
api.post('/rent/flat',manager,wrap(async(req,res)=>{
  const a=req.actor!;const v=z.object({effectiveMonth:z.string().regex(/^\d{4}-\d{2}$/),amount:positive}).parse(req.body);
  const effectiveMonth=monthDate(v.effectiveMonth);
  const row=await db.$transaction(async tx=>{
    await assertPeriodEditable(tx,a.messId,effectiveMonth);
    const r=await tx.flatRent.upsert({where:{messId_effectiveMonth:{messId:a.messId,effectiveMonth}},create:{messId:a.messId,effectiveMonth,amountPaisa:paisa(v.amount)},update:{amountPaisa:paisa(v.amount)}});
    await audit(tx,a,'rent.flat.set','FlatRent',r.id);return r;
  });res.json(safe(row));
}));
api.post('/rooms/:id/rent',manager,wrap(async(req,res)=>{
  const a=req.actor!;const v=z.object({effectiveMonth:z.string().regex(/^\d{4}-\d{2}$/),amount:positive}).parse(req.body);
  const effectiveMonth=monthDate(v.effectiveMonth);
  const row=await db.$transaction(async tx=>{
    const room=await tx.room.findFirst({where:{id:String(req.params.id),messId:a.messId}});
    if(!room)throw new Error('Room not found');
    await assertPeriodEditable(tx,a.messId,effectiveMonth);
    const r=await tx.roomRent.upsert({where:{roomId_effectiveMonth:{roomId:room.id,effectiveMonth}},create:{roomId:room.id,effectiveMonth,amountPaisa:paisa(v.amount)},update:{amountPaisa:paisa(v.amount)}});
    await audit(tx,a,'rent.room.set','RoomRent',r.id);return r;
  });res.json(safe(row));
}));
api.post('/rooms',manager,wrap(async(req,res)=>{
  const v=z.object({name:z.string().trim().min(1),monthlyRent:positive,effectiveMonth:z.string().regex(/^\d{4}-\d{2}$/)}).parse(req.body);
  const a=req.actor!;const effectiveMonth=monthDate(v.effectiveMonth);
  const room=await db.$transaction(async tx=>{
    await assertPeriodEditable(tx,a.messId,effectiveMonth);
    const r=await tx.room.create({data:{messId:a.messId,name:v.name}});
    await tx.roomRent.create({data:{roomId:r.id,effectiveMonth,amountPaisa:paisa(v.monthlyRent)}});
    await audit(tx,a,'room.create','Room',r.id);return r;
  });res.status(201).json(room);
}));
api.post('/rooms/:id/assign',manager,wrap(async(req,res)=>{const a=req.actor!;const v=z.object({memberId:z.string().uuid(),startAt:isoDate,endAt:isoDate.optional(),customShare:amount.optional()}).parse(req.body);const row=await db.$transaction(async tx=>{const room=await tx.room.findFirst({where:{id:String(req.params.id),messId:a.messId}});const member=await tx.membership.findFirst({where:{id:v.memberId,messId:a.messId}});if(!room||!member)throw new Error('Room or member not found');const start=date(v.startAt),end=v.endAt?date(v.endAt):null;if(end&&end<start)throw new Error('Invalid dates');await memberFor(tx,v.memberId,a.messId,start);if(end)await memberFor(tx,v.memberId,a.messId,end);const closed=await tx.period.findMany({where:{messId:a.messId,month:{lte:end||new Date('9999-12-31')},OR:[{status:'CLOSED'},{ledger:{some:{kind:'RENT_CHARGE'}}}]}});if(closed.some(p=>new Date(Date.UTC(p.month.getUTCFullYear(),p.month.getUTCMonth()+1,0))>=start))throw new Error('Assignment overlaps a posted or closed period');const existing=await tx.roomAssignment.findMany({where:{memberId:v.memberId}});if(existing.some(x=>x.startAt<=(end||new Date('9999-12-31'))&&(x.endAt||new Date('9999-12-31'))>=start))throw new Error('Overlapping room assignment');const r=await tx.roomAssignment.create({data:{roomId:room.id,memberId:v.memberId,startAt:start,endAt:end,customSharePaisa:v.customShare?paisa(v.customShare):undefined}});await audit(tx,a,'room.assign','RoomAssignment',r.id);return r;});res.status(201).json(safe(row));}));
api.post('/rooms/assignments/:id/end',manager,wrap(async(req,res)=>{
  const a=req.actor!;
  const v=z.object({periodId:z.string().uuid(),endAt:isoDate,reason:z.string().trim().min(3).max(500)}).parse(req.body);
  const row=await db.$transaction(async tx=>{
    const period=await periodFor(tx,v.periodId,a.messId);
    inPeriod(v.endAt,period.month);
    const assignment=await tx.roomAssignment.findFirst({where:{id:String(req.params.id),room:{messId:a.messId}}});
    if(!assignment)throw new Error('Room assignment not found');
    const end=date(v.endAt);
    if(end<assignment.startAt||assignment.endAt&&end>assignment.endAt)throw new Error('Invalid assignment end date');
    const posted=await tx.period.findMany({where:{messId:a.messId,month:{gte:monthDate(end.toISOString().slice(0,7))},OR:[{status:'CLOSED'},{ledger:{some:{kind:'RENT_CHARGE'}}}]}});
    if(posted.length)throw new Error('Assignment change overlaps posted or closed rent');
    const updated=await tx.roomAssignment.update({where:{id:assignment.id},data:{endAt:end}});
    await audit(tx,a,'room.assignment.end','RoomAssignment',assignment.id,v.reason);
    return updated;
  });
  res.json(safe(row));
}));
api.get('/utility-categories',manager,wrap(async(req,res)=>res.json(await db.utilityCategory.findMany({where:{messId:req.actor!.messId},orderBy:{name:'asc'}}))));
api.post('/utility-categories',manager,wrap(async(req,res)=>{const a=req.actor!;const v=z.object({periodId:z.string().uuid(),name:z.string().trim().min(1).max(100)}).parse(req.body);const row=await db.$transaction(async tx=>{await periodFor(tx,v.periodId,a.messId);const category=await tx.utilityCategory.create({data:{messId:a.messId,name:v.name}});await audit(tx,a,'utility.category.create','UtilityCategory',category.id);return category;});res.status(201).json(row);}));
api.get('/utilities',wrap(async(req,res)=>{const a=req.actor!;const bills=await db.utilityBill.findMany({where:{period:{messId:a.messId},...(a.role==='MEMBER'?{allocations:{some:{memberId:a.memberId}}}:{})},include:{category:true,allocations:{where:a.role==='MEMBER'?{memberId:a.memberId}:undefined}}});res.json(safe(a.role==='MEMBER'?bills.map(({amountPaisa,note,...bill})=>bill):bills));}));
api.post('/utilities',manager,wrap(async(req,res)=>{
  const a=req.actor!;
  const v=z.object({
    periodId:z.string().uuid(),categoryId:z.string().uuid(),
    amount:positive.optional(),rate:positive.optional(),
    method:z.enum(['equal','memberDays','fixed','custom']),
    memberIds:z.array(z.string().uuid()).optional(),
    allocations:z.array(z.object({memberId:z.string().uuid(),amount:amount,reason:z.string().optional()})).optional(),
    note:z.string().optional()
  }).parse(req.body);
  const row=await db.$transaction(async tx=>{
    const period=await periodFor(tx,v.periodId,a.messId);
    const cat=await tx.utilityCategory.findFirst({where:{id:v.categoryId,messId:a.messId,active:true}});
    if(!cat)throw new Error('Active utility category not found');
    const ids=v.method==='custom'?(v.allocations||[]).map(x=>x.memberId):v.memberIds||[];
    if(!ids.length||new Set(ids).size!==ids.length)throw new Error('Choose unique eligible members');
    const members=await tx.membership.findMany({where:{id:{in:ids},messId:a.messId}});
    if(members.length!==ids.length)throw new Error('Invalid member');
    const first=period.month;
    const last=new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth()+1,0));
    const calendarDays=BigInt(daysInMonth(first));
    const eligibleDays=ids.map(id=>{
      const member=members.find(m=>m.id===id)!;
      const from=member.joinedAt>first?member.joinedAt:first;
      const to=member.leftAt&&member.leftAt<last?member.leftAt:last;
      return from>to?0:Math.round((to.getTime()-from.getTime())/86400000)+1;
    });
    if(eligibleDays.some(x=>x===0))throw new Error('Member is not eligible in this period');
    let total:bigint;
    let values:bigint[];
    if(v.method==='custom'){
      if(!v.amount)throw new Error('Source bill amount is required');
      total=paisa(v.amount);values=v.allocations!.map(x=>paisa(x.amount));
    }else if(v.method==='fixed'){
      if(!v.rate)throw new Error('Fixed rate is required');
      const ratePaisa=paisa(v.rate);
      total=(ratePaisa*eligibleDays.reduce((sum,days)=>sum+BigInt(days),0n)+calendarDays/2n)/calendarDays;
      if(v.amount&&paisa(v.amount)!==total)throw new Error('Fixed-rate allocations do not reconcile to source bill');
      values=allocate(total,eligibleDays.map(BigInt),ids);
    }else{
      if(!v.amount)throw new Error('Source bill amount is required');
      total=paisa(v.amount);
      values=allocate(total,v.method==='equal'?ids.map(()=>1n):eligibleDays.map(BigInt),ids);
    }
    if(values.reduce((sum,x)=>sum+x,0n)!==total)throw new Error('Allocations do not reconcile');
    const bill=await tx.utilityBill.create({data:{periodId:v.periodId,categoryId:v.categoryId,amountPaisa:total,method:v.method,note:v.note}});
    for(let i=0;i<ids.length;i++){
      await tx.utilityAllocation.create({data:{billId:bill.id,memberId:ids[i],amountPaisa:values[i],eligibleDays:eligibleDays[i],reason:v.method==='custom'?v.allocations?.[i]?.reason:undefined}});
      if(values[i]!==0n)await tx.ledgerEntry.create({data:{periodId:v.periodId,memberId:ids[i],category:'UTILITY',amountPaisa:-values[i],kind:'UTILITY_CHARGE',sourceKey:`utility:${bill.id}:${ids[i]}`}});
    }
    await audit(tx,a,'utility.post','UtilityBill',bill.id);return bill;
  },{isolationLevel:'Serializable'});
  res.status(201).json(safe(row));
}));
api.get('/meal',wrap(async(req,res)=>{const a=req.actor!,periodId=String(req.query.periodId||'');const p=await db.period.findFirst({where:{id:periodId,messId:a.messId}});if(!p)return res.status(404).json({error:'Period not found'});const filter=a.role==='MEMBER'?{memberId:a.memberId}:{};res.json({period:p,summary:await db.mealSummary.findMany({where:{periodId,...filter}}),daily:await db.dailyMeal.findMany({where:{periodId,...filter}})});}));
api.post('/meal/settings',manager,wrap(async(req,res)=>{
  const a=req.actor!;const v=z.object({periodId:z.string().uuid(),mode:z.enum(['SUMMARY','DETAILED']),breakfastHalf:z.boolean(),confirmTransition:z.boolean().optional()}).parse(req.body);
  const result=await db.$transaction(async tx=>{
    const period=await periodFor(tx,v.periodId,a.messId);
    const changedMode=period.mealMode!==v.mode;
    const summary=changedMode?await tx.mealSummary.findMany({where:{periodId:period.id}}):[];
    const daily=changedMode?await tx.dailyMeal.findMany({where:{periodId:period.id}}):[];
    if(changedMode&&(summary.length||daily.length)&&!v.confirmTransition)throw new Error('Confirm meal mode transition to archive the existing draft');
    if(changedMode){
      await audit(tx,a,'meal.mode.change','Period',period.id,undefined);
      await tx.auditLog.create({data:{messId:a.messId,actorId:a.userId,action:'meal.draft.archive',entity:'Period',entityId:period.id,data:{from:period.mealMode,to:v.mode,summary,daily}}});
      if(v.mode==='SUMMARY'){
        await tx.mealSummary.deleteMany({where:{periodId:period.id}});
        const totals=new Map<string,{breakfast:number;lunch:number;dinner:number}>();
        for(const row of daily){const current=totals.get(row.memberId)||{breakfast:0,lunch:0,dinner:0};current.breakfast+=row.breakfast||0;current.lunch+=row.lunch||0;current.dinner+=row.dinner||0;totals.set(row.memberId,current);}
        for(const [memberId,counts] of totals)await tx.mealSummary.create({data:{periodId:period.id,memberId,...counts}});
      }else{
        await tx.dailyMeal.deleteMany({where:{periodId:period.id}});
      }
    }
    const updated=await tx.period.update({where:{id:period.id},data:{mealMode:v.mode,breakfastHalf:v.breakfastHalf,revision:{increment:1},calculationRevision:null,calculationConfirmedAt:null,mealRate:null}});
    await audit(tx,a,'meal.settings','Period',period.id);
    return updated;
  },{isolationLevel:'Serializable'});
  res.json(result);
}));
api.post('/meal/summary',manager,wrap(async(req,res)=>{const a=req.actor!;const v=z.object({periodId:z.string().uuid(),memberId:z.string().uuid(),breakfast:z.number().int().min(0),lunch:z.number().int().min(0),dinner:z.number().int().min(0)}).parse(req.body);const row=await db.$transaction(async tx=>{const p=await periodFor(tx,v.periodId,a.messId);if(p.mealMode!=='SUMMARY')throw new Error('Month is in detailed mode');const last=new Date(Date.UTC(p.month.getUTCFullYear(),p.month.getUTCMonth()+1,0));const member=await tx.membership.findFirst({where:{id:v.memberId,messId:a.messId,joinedAt:{lte:last},OR:[{leftAt:null},{leftAt:{gte:p.month}}]}});if(!member)throw new Error('Member was not present in this period');const r=await tx.mealSummary.upsert({where:{periodId_memberId:{periodId:v.periodId,memberId:v.memberId}},create:v,update:{breakfast:v.breakfast,lunch:v.lunch,dinner:v.dinner}});await tx.period.update({where:{id:p.id},data:{revision:{increment:1},calculationRevision:null,calculationConfirmedAt:null}});return r;});res.json(row);}));
api.post('/meal/daily',manager,wrap(async(req,res)=>{const a=req.actor!;const v=z.object({periodId:z.string().uuid(),memberId:z.string().uuid(),date:isoDate,breakfast:z.number().int().min(0),lunch:z.number().int().min(0),dinner:z.number().int().min(0)}).parse(req.body);const row=await db.$transaction(async tx=>{const p=await periodFor(tx,v.periodId,a.messId);if(p.mealMode!=='DETAILED')throw new Error('Month is in summary mode');inPeriod(v.date,p.month);await memberFor(tx,v.memberId,a.messId,date(v.date));const r=await tx.dailyMeal.upsert({where:{periodId_memberId_date:{periodId:v.periodId,memberId:v.memberId,date:date(v.date)}},create:{...v,date:date(v.date)},update:{breakfast:v.breakfast,lunch:v.lunch,dinner:v.dinner}});await tx.period.update({where:{id:p.id},data:{revision:{increment:1},calculationRevision:null,calculationConfirmedAt:null}});return r;});res.json(row);}));
api.get('/bazar',wrap(async(req,res)=>{
  const a=req.actor!;
  const scope={period:{messId:a.messId}};
  const [assignments,advances,purchases,approved]=await Promise.all([
    db.bazarAssignment.findMany({where:{...scope,...(a.role==='MEMBER'?{memberId:a.memberId}:{})}}),
    db.advance.findMany({where:{...scope,...(a.role==='MEMBER'?{memberId:a.memberId}:{})}}),
    db.purchase.findMany({where:{...scope,...(a.role==='MEMBER'?{memberId:a.memberId}:{})},orderBy:{date:'desc'}}),
    db.purchase.findMany({where:{...scope,status:'APPROVED'},select:{id:true,periodId:true,date:true,items:true,totalPaisa:true},orderBy:{date:'desc'}})
  ]);
  const approvedExpensePaisa=approved.reduce((sum,row)=>sum+row.totalPaisa,0n);
  res.json(safe({assignments,advances,purchases,approvedGroceries:approved,approvedExpensePaisa}));
}));
api.post('/bazar/assignments',manager,wrap(async(req,res)=>{const a=req.actor!;const v=z.object({periodId:z.string().uuid(),memberId:z.string().uuid(),startAt:isoDate,endAt:isoDate,note:z.string().optional()}).parse(req.body);const r=await db.$transaction(async tx=>{const period=await periodFor(tx,v.periodId,a.messId);inPeriod(v.startAt,period.month);inPeriod(v.endAt,period.month);if(date(v.endAt)<date(v.startAt))throw new Error('Invalid assignment dates');await memberFor(tx,v.memberId,a.messId,date(v.startAt));await memberFor(tx,v.memberId,a.messId,date(v.endAt));const row=await tx.bazarAssignment.create({data:{...v,startAt:date(v.startAt),endAt:date(v.endAt)}});await audit(tx,a,'bazar.assign','BazarAssignment',row.id);return row;});res.status(201).json(r);}));
api.post('/bazar/advances',manager,wrap(async(req,res)=>{const a=req.actor!;const v=z.object({periodId:z.string().uuid(),memberId:z.string().uuid(),amount:positive,issuedAt:isoDate,note:z.string().optional()}).parse(req.body);const r=await db.$transaction(async tx=>{const period=await periodFor(tx,v.periodId,a.messId);inPeriod(v.issuedAt,period.month);await memberFor(tx,v.memberId,a.messId,date(v.issuedAt));if(await fundBalance(tx,a.messId)<paisa(v.amount))throw new Error('Insufficient grocery cash');const row=await tx.advance.create({data:{periodId:v.periodId,memberId:v.memberId,issuedPaisa:paisa(v.amount),issuedAt:date(v.issuedAt),note:v.note}});await tx.fundEntry.create({data:{messId:a.messId,periodId:v.periodId,amountPaisa:-row.issuedPaisa,kind:'ADVANCE',sourceKey:`advance:${row.id}`}});await audit(tx,a,'advance.issue','Advance',row.id);return row;},{isolationLevel:'Serializable'});res.status(201).json(safe(r));}));
api.post('/bazar/advances/:id/return',manager,wrap(async(req,res)=>{const a=req.actor!;const v=z.object({amount:positive}).parse(req.body);const r=await db.$transaction(async tx=>{const adv=await tx.advance.findFirst({where:{id:String(req.params.id),period:{messId:a.messId}}});if(!adv)throw new Error('Advance not found');await periodFor(tx,adv.periodId,a.messId);if(adv.issuedPaisa-adv.spentPaisa-adv.returnedPaisa<paisa(v.amount))throw new Error('Return exceeds outstanding advance');const row=await tx.advance.update({where:{id:adv.id},data:{returnedPaisa:{increment:paisa(v.amount)}}});await tx.fundEntry.create({data:{messId:a.messId,periodId:adv.periodId,amountPaisa:paisa(v.amount),kind:'ADVANCE_RETURN',sourceKey:`return:${token()}`}});await audit(tx,a,'advance.return','Advance',adv.id);return row;},{isolationLevel:'Serializable'});res.json(safe(r));}));
api.post('/bazar/purchases',wrap(async(req,res)=>{const a=req.actor!;const v=z.object({periodId:z.string().uuid(),memberId:z.string().uuid().optional(),date:isoDate,funding:z.enum(['ADVANCE','DIRECT','PERSONAL']),advanceId:z.string().uuid().optional(),items:z.array(z.object({name:z.string().trim().min(1),quantity,unit:z.string().trim().min(1),unitPrice:positive.optional(),total:positive})).min(1),note:z.string().optional()}).parse(req.body);const memberId=a.role==='MANAGER'?(v.memberId||a.memberId):a.memberId;for(const item of v.items)if(item.unitPrice){const calculated=(quantityMilli(item.quantity)*paisa(item.unitPrice)+500n)/1000n;if(calculated!==paisa(item.total))throw new Error('Item total does not match quantity and unit price');}const total=v.items.reduce((s,x)=>s+paisa(x.total),0n);const r=await db.$transaction(async tx=>{const period=await periodFor(tx,v.periodId,a.messId);inPeriod(v.date,period.month);await memberFor(tx,memberId,a.messId,date(v.date));if(a.role==='MEMBER'&&!await tx.bazarAssignment.findFirst({where:{memberId,periodId:v.periodId,startAt:{lte:date(v.date)},endAt:{gte:date(v.date)}}}))throw new Error('No bazar assignment for this date');if(v.funding==='ADVANCE'){if(!v.advanceId||!await tx.advance.findFirst({where:{id:v.advanceId,periodId:v.periodId,memberId}}))throw new Error('Valid advance is required');}else if(v.advanceId)throw new Error('Advance link is only valid for advance funding');const row=await tx.purchase.create({data:{periodId:v.periodId,memberId,date:date(v.date),funding:v.funding,advanceId:v.advanceId,totalPaisa:total,items:v.items,note:v.note,status:a.role==='MANAGER'?'APPROVED':'PENDING',reviewedById:a.role==='MANAGER'?a.userId:undefined}});if(a.role==='MANAGER')await postPurchase(tx,a,row);await audit(tx,a,'purchase.submit','Purchase',row.id);return row;},{isolationLevel:'Serializable'});res.status(201).json(safe(r));}));
async function postPurchase(tx:any,a:any,p:any){if(p.funding==='ADVANCE'){const adv=await tx.advance.findFirst({where:{id:p.advanceId,memberId:p.memberId,periodId:p.periodId}});if(!adv||adv.issuedPaisa-adv.spentPaisa-adv.returnedPaisa<p.totalPaisa)throw new Error('Insufficient advance');await tx.advance.update({where:{id:adv.id},data:{spentPaisa:{increment:p.totalPaisa}}});}else if(p.funding==='DIRECT'){if(await fundBalance(tx,a.messId)<p.totalPaisa)throw new Error('Insufficient grocery cash');await tx.fundEntry.create({data:{messId:a.messId,periodId:p.periodId,amountPaisa:-p.totalPaisa,kind:'DIRECT_PURCHASE',sourceKey:`purchase:${p.id}`}});}await tx.period.update({where:{id:p.periodId},data:{revision:{increment:1},calculationRevision:null,calculationConfirmedAt:null}});}
api.post('/bazar/purchases/:id/review',manager,wrap(async(req,res)=>{const a=req.actor!;const v=z.object({approve:z.boolean(),reason:z.string().optional()}).parse(req.body);const r=await db.$transaction(async tx=>{const p=await tx.purchase.findFirst({where:{id:String(req.params.id),period:{messId:a.messId}}});if(!p||p.status!=='PENDING')throw new Error('Purchase is not pending');await periodFor(tx,p.periodId,a.messId);if(v.approve)await postPurchase(tx,a,p);const row=await tx.purchase.update({where:{id:p.id},data:{status:v.approve?'APPROVED':'REJECTED',reviewReason:v.reason,reviewedById:a.userId}});await audit(tx,a,'purchase.review','Purchase',p.id,v.reason);return row;},{isolationLevel:'Serializable'});res.json(safe(r));}));
api.get('/bazar/reimbursements',manager,wrap(async(req,res)=>{
  const a=req.actor!;
  const purchases=await db.purchase.findMany({where:{period:{messId:a.messId},status:'APPROVED',funding:'PERSONAL'},include:{member:{include:{user:{select:{name:true}}}}}});
  const rows=await Promise.all(purchases.map(async purchase=>{
    const entries=await db.fundEntry.findMany({where:{messId:a.messId,sourceKey:{startsWith:`reimbursement:${purchase.id}:`}}});
    const paidPaisa=-entries.reduce((sum,entry)=>sum+entry.amountPaisa,0n);
    return{purchase,paidPaisa,outstandingPaisa:purchase.totalPaisa-paidPaisa};
  }));
  res.json(safe(rows));
}));
api.get('/fund/reconciliation',manager,wrap(async(req,res)=>{
  const a=req.actor!;
  const [entries,advances,purchases,topUps]=await Promise.all([
    db.fundEntry.findMany({where:{messId:a.messId},orderBy:{createdAt:'asc'}}),
    db.advance.findMany({where:{period:{messId:a.messId}}}),
    db.purchase.findMany({where:{period:{messId:a.messId},status:'APPROVED'}}),
    db.fundTopUp.findMany({where:{messId:a.messId},orderBy:{createdAt:'asc'}})
  ]);
  const balance=(kind:string)=>entries.filter(e=>e.kind===kind).reduce((sum,e)=>sum+e.amountPaisa,0n);
  res.json(safe({
    availableCashPaisa:entries.reduce((sum,e)=>sum+e.amountPaisa,0n),
    depositsPaisa:balance('DEPOSIT')+balance('DEPOSIT_REVERSAL'),
    topUpsPaisa:balance('TOP_UP')+balance('TOP_UP_REPAYMENT'),
    advanceCashPaisa:balance('ADVANCE')+balance('ADVANCE_RETURN'),
    directPurchasesPaisa:-balance('DIRECT_PURCHASE'),
    reimbursementsPaisa:-balance('REIMBURSEMENT'),
    refundsPaisa:-balance('REFUND'),
    groceryExpensePaisa:purchases.reduce((sum,p)=>sum+p.totalPaisa,0n),
    outstandingAdvancesPaisa:advances.reduce((sum,x)=>sum+x.issuedPaisa-x.spentPaisa-x.returnedPaisa,0n),
    outstandingReimbursementsPaisa:purchases.filter(p=>p.funding==='PERSONAL').reduce((sum,p)=>sum+p.totalPaisa+entries.filter(e=>e.sourceKey.startsWith(`reimbursement:${p.id}:`)).reduce((paid,e)=>paid+e.amountPaisa,0n),0n),
    outstandingTopUpLiabilityPaisa:topUps.reduce((sum,x)=>sum+x.amountPaisa-x.repaidPaisa,0n),
    topUps,entries
  }));
}));
api.post('/fund/top-ups',manager,wrap(async(req,res)=>{
  const a=req.actor!;
  const v=z.object({periodId:z.string().uuid(),ownerMemberId:z.string().uuid(),amount:positive,reason:z.string().trim().min(3).max(500)}).parse(req.body);
  const row=await db.$transaction(async tx=>{
    await periodFor(tx,v.periodId,a.messId);
    await memberFor(tx,v.ownerMemberId,a.messId);
    const topUp=await tx.fundTopUp.create({data:{messId:a.messId,periodId:v.periodId,ownerMemberId:v.ownerMemberId,amountPaisa:paisa(v.amount),reason:v.reason}});
    await tx.fundEntry.create({data:{messId:a.messId,periodId:v.periodId,amountPaisa:topUp.amountPaisa,kind:'TOP_UP',sourceKey:`top-up:${topUp.id}`,note:v.reason}});
    await audit(tx,a,'fund.top-up','FundTopUp',topUp.id,v.reason);
    return topUp;
  },{isolationLevel:'Serializable'});
  res.status(201).json(safe(row));
}));
api.post('/fund/top-ups/:id/repay',manager,wrap(async(req,res)=>{
  const a=req.actor!;
  const v=z.object({periodId:z.string().uuid(),amount:positive,reason:z.string().trim().min(3).max(500)}).parse(req.body);
  const row=await db.$transaction(async tx=>{
    await periodFor(tx,v.periodId,a.messId);
    const topUp=await tx.fundTopUp.findFirst({where:{id:String(req.params.id),messId:a.messId}});
    if(!topUp)throw new Error('Top-up not found');
    const amountPaisa=paisa(v.amount);
    if(amountPaisa>topUp.amountPaisa-topUp.repaidPaisa)throw new Error('Repayment exceeds top-up liability');
    if(await fundBalance(tx,a.messId)<amountPaisa)throw new Error('Insufficient grocery cash');
    const updated=await tx.fundTopUp.update({where:{id:topUp.id},data:{repaidPaisa:{increment:amountPaisa}}});
    await tx.fundEntry.create({data:{messId:a.messId,periodId:v.periodId,amountPaisa:-amountPaisa,kind:'TOP_UP_REPAYMENT',sourceKey:`top-up-repayment:${topUp.id}:${token()}`,note:v.reason}});
    await audit(tx,a,'fund.top-up.repay','FundTopUp',topUp.id,v.reason);
    return updated;
  },{isolationLevel:'Serializable'});
  res.json(safe(row));
}));
api.post('/bazar/purchases/:id/reimburse',manager,wrap(async(req,res)=>{
  const a=req.actor!;
  const v=z.object({periodId:z.string().uuid(),amount:positive,paidAt:isoDate,reference:z.string().trim().max(200).optional()}).parse(req.body);
  const result=await db.$transaction(async tx=>{
    const period=await periodFor(tx,v.periodId,a.messId);
    inPeriod(v.paidAt,period.month);
    const purchase=await tx.purchase.findFirst({where:{id:String(req.params.id),period:{messId:a.messId},status:'APPROVED',funding:'PERSONAL'}});
    if(!purchase)throw new Error('Approved personal purchase not found');
    const previous=await tx.fundEntry.findMany({where:{messId:a.messId,sourceKey:{startsWith:`reimbursement:${purchase.id}:`}}});
    const amountPaisa=paisa(v.amount);
    if(-previous.reduce((sum,row)=>sum+row.amountPaisa,0n)+amountPaisa>purchase.totalPaisa)throw new Error('Reimbursement exceeds personal purchase');
    if(await fundBalance(tx,a.messId)<amountPaisa)throw new Error('Insufficient grocery cash');
    const entry=await tx.fundEntry.create({data:{messId:a.messId,periodId:v.periodId,amountPaisa:-amountPaisa,kind:'REIMBURSEMENT',sourceKey:`reimbursement:${purchase.id}:${token()}`,note:`${v.paidAt} ${v.reference||''}`.trim()}});
    await audit(tx,a,'purchase.reimburse','Purchase',purchase.id,v.reference);
    return entry;
  },{isolationLevel:'Serializable'});
  res.status(201).json(safe(result));
}));
api.get('/meal/calculation',manager,wrap(async(req,res)=>{const a=req.actor!,id=String(req.query.periodId||'');const p=await db.period.findFirst({where:{id,messId:a.messId}});if(!p)return res.status(404).json({error:'Period not found'});const meals=p.mealMode==='SUMMARY'?await db.mealSummary.findMany({where:{periodId:id}}):await db.dailyMeal.findMany({where:{periodId:id}});const units=new Map<string,bigint>();for(const m of meals)units.set(m.memberId,(units.get(m.memberId)||0n)+BigInt(m.breakfast||0)*(p.breakfastHalf?1n:2n)+BigInt((m.lunch||0)+(m.dinner||0))*2n);const purchases=await db.purchase.findMany({where:{periodId:id,status:'APPROVED'}});const expense=purchases.reduce((s,x)=>s+x.totalPaisa,0n);const totalUnits=[...units.values()].reduce((s,x)=>s+x,0n);if(expense>0n&&totalUnits===0n)return res.status(409).json({error:'Positive grocery expense with zero meal units'});const ids=[...units.keys()];const charges=allocate(expense,ids.map(x=>units.get(x)!),ids);res.json({revision:p.revision,expense:formatPaisa(expense),weightedUnits:formatHalfUnits(totalUnits),allocations:ids.map((memberId,i)=>({memberId,weightedUnits:formatHalfUnits(units.get(memberId)!),charge:formatPaisa(charges[i])}))});}));
api.post('/periods/:id/confirm-calculation',manager,wrap(async(req,res)=>{const a=req.actor!;const v=z.object({revision:z.number().int()}).parse(req.body);const p=await db.$transaction(async tx=>{const row=await periodFor(tx,String(req.params.id),a.messId);if(row.revision!==v.revision)throw new Error('Stale calculation revision');await assertMealComplete(tx,row,a.messId);const approved=await tx.purchase.findMany({where:{periodId:row.id,status:'APPROVED'}});const expense=approved.reduce((s,x)=>s+x.totalPaisa,0n);const meals=row.mealMode==='SUMMARY'?await tx.mealSummary.findMany({where:{periodId:row.id}}):await tx.dailyMeal.findMany({where:{periodId:row.id}});const units=meals.reduce((s,x)=>s+BigInt(x.breakfast||0)*(row.breakfastHalf?1n:2n)+BigInt((x.lunch||0)+(x.dinner||0))*2n,0n);if(expense>0n&&units===0n)throw new Error('Positive expense with zero meal units');const updated=await tx.period.update({where:{id:row.id},data:{calculationRevision:row.revision,calculationConfirmedAt:new Date(),mealRate:units?`${expense*2n}/${units}`:null}});await audit(tx,a,'meal.confirm','Period',row.id);return updated;});res.json(p);}));
api.post('/periods/:id/close',manager,wrap(async(req,res)=>{const a=req.actor!;const p=await db.$transaction(async tx=>{const row=await periodFor(tx,String(req.params.id),a.messId);if(row.calculationRevision!==row.revision)throw new Error('Meal calculation is stale or unconfirmed');await assertMealComplete(tx,row,a.messId);const preview=await rentPreview(row.id,a.messId,tx);const rentRows=await tx.ledgerEntry.findMany({where:{periodId:row.id,kind:{in:['RENT_CHARGE','VACANCY_CHARGE']}}});if(rentRows.reduce((sum,entry)=>sum-entry.amountPaisa,0n)!==preview.flatRentPaisa)throw new Error('Rent allocations do not reconcile');const bills=await tx.utilityBill.findMany({where:{periodId:row.id},include:{allocations:true}});if(bills.some(bill=>bill.allocations.reduce((sum,entry)=>sum+entry.amountPaisa,0n)!==bill.amountPaisa))throw new Error('Utility allocations do not reconcile');if(await tx.payment.count({where:{periodId:row.id,status:'PENDING'}})||await tx.purchase.count({where:{periodId:row.id,status:'PENDING'}}))throw new Error('Pending approvals prevent closing');const advances=await tx.advance.findMany({where:{periodId:row.id}});if(advances.some(x=>x.issuedPaisa!==x.spentPaisa+x.returnedPaisa))throw new Error('Outstanding advances require settlement');const meals=row.mealMode==='SUMMARY'?await tx.mealSummary.findMany({where:{periodId:row.id}}):await tx.dailyMeal.findMany({where:{periodId:row.id}});const units=new Map<string,bigint>();for(const m of meals)units.set(m.memberId,(units.get(m.memberId)||0n)+BigInt(m.breakfast||0)*(row.breakfastHalf?1n:2n)+2n*BigInt((m.lunch||0)+(m.dinner||0)));const purchases=await tx.purchase.findMany({where:{periodId:row.id,status:'APPROVED'}});const expense=purchases.reduce((s,x)=>s+x.totalPaisa,0n);if(expense>0n&&![...units.values()].some(x=>x>0n))throw new Error('Positive expense with zero meal units');const ids=[...units.keys()];const charges=allocate(expense,ids.map(id=>units.get(id)!),ids);for(let i=0;i<ids.length;i++)if(charges[i])await tx.ledgerEntry.create({data:{periodId:row.id,memberId:ids[i],category:'MEAL',amountPaisa:-charges[i],kind:'MEAL_CHARGE',sourceKey:`meal:${row.id}:${row.revision}:${ids[i]}`}});const members=await tx.membership.findMany({where:{messId:a.messId}});for(const m of members)for(const category of ['RENT','UTILITY','MEAL'] as const){const all=await tx.ledgerEntry.findMany({where:{memberId:m.id,category},include:{period:true}});const current=all.filter(e=>e.periodId===row.id),prior=all.filter(e=>e.period.month<row.month);const opening=prior.reduce((s,e)=>s+e.amountPaisa,0n),payments=current.filter(e=>e.kind==='PAYMENT').reduce((s,e)=>s+e.amountPaisa,0n),charge=-current.filter(e=>e.kind.endsWith('_CHARGE')||e.kind==='CHARGE_REVERSAL').reduce((s,e)=>s+e.amountPaisa,0n),closing=opening+current.reduce((s,e)=>s+e.amountPaisa,0n);await tx.statement.create({data:{periodId:row.id,memberId:m.id,revision:row.revision,category,openingPaisa:opening,paymentsPaisa:payments,chargesPaisa:charge,adjustmentsPaisa:closing-opening-payments+charge,closingPaisa:closing,detail:{sourceKeys:current.map(e=>e.sourceKey)}}});}const closed=await tx.period.update({where:{id:row.id},data:{status:'CLOSED',closedAt:new Date()}});await audit(tx,a,'period.close','Period',row.id);return closed;},{isolationLevel:'Serializable'});res.json(p);}));

api.post('/payments/:id/reverse',manager,wrap(async(req,res)=>{
  const a=req.actor!;const {reason}=z.object({reason:z.string().trim().min(3).max(500)}).parse(req.body);
  const row=await db.$transaction(async tx=>{
    const payment=await tx.payment.findFirst({where:{id:String(req.params.id),period:{messId:a.messId}}});
    if(!payment||payment.status!=='APPROVED')throw new Error('Approved payment not found');
    await periodFor(tx,payment.periodId,a.messId);
    if(payment.category==='MEAL'&&await fundBalance(tx,a.messId)<payment.amountPaisa)throw new Error('Insufficient grocery cash to reverse deposit');
    await tx.ledgerEntry.create({data:{periodId:payment.periodId,memberId:payment.memberId,category:payment.category,amountPaisa:-payment.amountPaisa,kind:'PAYMENT_REVERSAL',sourceKey:`payment-reversal:${payment.id}`,reason}});
    if(payment.category==='MEAL')await tx.fundEntry.create({data:{messId:a.messId,periodId:payment.periodId,amountPaisa:-payment.amountPaisa,kind:'DEPOSIT_REVERSAL',sourceKey:`payment-reversal:${payment.id}`,note:reason}});
    const result=await tx.payment.update({where:{id:payment.id},data:{status:'REVERSED',reviewReason:reason,reviewedById:a.userId}});
    await audit(tx,a,'payment.reverse','Payment',payment.id,reason);return result;
  },{isolationLevel:'Serializable'});res.json(safe(row));
}));
api.post('/refunds',manager,wrap(async(req,res)=>{
  const a=req.actor!;const v=z.object({periodId:z.string().uuid(),memberId:z.string().uuid(),category:z.enum(['RENT','UTILITY','MEAL']),amount:positive,reason:z.string().trim().min(3).max(500)}).parse(req.body);
  const result=await db.$transaction(async tx=>{
    await periodFor(tx,v.periodId,a.messId);await memberFor(tx,v.memberId,a.messId);
    const amountPaisa=paisa(v.amount);
    const entries=await tx.ledgerEntry.findMany({where:{memberId:v.memberId,category:v.category},select:{amountPaisa:true}});
    if(entries.reduce((s,e)=>s+e.amountPaisa,0n)<amountPaisa)throw new Error('Refund exceeds member credit');
    if(v.category==='MEAL'&&await fundBalance(tx,a.messId)<amountPaisa)throw new Error('Insufficient grocery cash');
    const id=token();
    const entry=await tx.ledgerEntry.create({data:{periodId:v.periodId,memberId:v.memberId,category:v.category,amountPaisa:-amountPaisa,kind:'REFUND',sourceKey:`refund:${id}`,reason:v.reason}});
    if(v.category==='MEAL')await tx.fundEntry.create({data:{messId:a.messId,periodId:v.periodId,amountPaisa:-amountPaisa,kind:'REFUND',sourceKey:`refund:${id}`,note:v.reason}});
    await audit(tx,a,'refund.issue','LedgerEntry',entry.id,v.reason);return entry;
  },{isolationLevel:'Serializable'});res.status(201).json(safe(result));
}));
api.post('/periods/:id/reopen',manager,wrap(async(req,res)=>{
  const a=req.actor!;const {reason}=z.object({reason:z.string().trim().min(3).max(500)}).parse(req.body);
  const result=await db.$transaction(async tx=>{
    const period=await tx.period.findFirst({where:{id:String(req.params.id),messId:a.messId,status:'CLOSED'}});
    if(!period)throw new Error('Closed period not found');
    if(await tx.period.count({where:{messId:a.messId,status:'CLOSED',month:{gt:period.month}}}))throw new Error('Reopen later closed periods first');
    const updated=await tx.period.update({where:{id:period.id},data:{status:'OPEN',revision:{increment:1},closedAt:null,calculationRevision:null,calculationConfirmedAt:null,mealRate:null}});
    const charges=await tx.ledgerEntry.findMany({where:{periodId:period.id,kind:'MEAL_CHARGE'}});
    for(const entry of charges)if(!await tx.ledgerEntry.findUnique({where:{sourceKey:`charge-reversal:${entry.id}`}}))await tx.ledgerEntry.create({data:{periodId:period.id,memberId:entry.memberId,category:'MEAL',amountPaisa:-entry.amountPaisa,kind:'CHARGE_REVERSAL',sourceKey:`charge-reversal:${entry.id}`,reason}});
    await audit(tx,a,'period.reopen','Period',period.id,reason);return updated;
  },{isolationLevel:'Serializable'});res.json(result);
}));
app.use('/api/v1',api);
app.use((err:unknown,_req:express.Request,res:express.Response,_next:express.NextFunction)=>{if(err instanceof ZodError) return res.status(400).json({error:'Validation failed',fields:err.issues});if(err instanceof Prisma.PrismaClientKnownRequestError&&err.code==='P2034')return res.status(409).json({error:'Concurrent change; refresh and try again'});const message=err instanceof Error?err.message:'Unexpected error';const code=/closed|pending|cash|revision|duplicate/i.test(message)?409:400;res.status(code).json({error:message});});
if(process.env.NODE_ENV!=='test') app.listen(Number(process.env.PORT||4000),()=>console.log('MessLedger API on port '+(process.env.PORT||4000)));
