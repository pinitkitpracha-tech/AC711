#!/usr/bin/env node
'use strict';
/* smoke.js — ทดสอบระบบจริงแบบครบวงจร (รัน: npm test)
   สตาร์ทเซิร์ฟเวอร์ด้วยฐานข้อมูลชั่วคราว → สมัคร → ยืนยันอีเมล → เข้าสู่ระบบ → สร้างสินค้า/พนักงาน/บิลขาย
   → รีสตาร์ทเซิร์ฟเวอร์แล้วข้อมูลยังอยู่ → ระงับบัญชี (402) → แจ้งชำระเงิน → แอดมินอนุมัติ → ใบกำกับภาษี → ส่งออก/กู้คืนข้อมูล */
const { spawn } = require('child_process');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 3900 + Math.floor(Math.random() * 100);
const S = `http://127.0.0.1:${PORT}`;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ac711-test-'));
const http = require('http');
const crypto = require('crypto');
/* LINE stub: จำลอง api.line.me เก็บข้อความ reply/push ที่เซิร์ฟเวอร์ส่งออก */
const LINE_PORT = PORT + 100; const LINE_SECRET = 'smoke-line-secret'; const lineOut = [];
let stubWebhook = { endpoint: '', active: false };
const lineStub = http.createServer((req, res) => { let b = ''; req.on('data', d => b += d); req.on('end', () => { const body = JSON.parse(b || '{}'); lineOut.push({ method: req.method, path: req.url, auth: req.headers.authorization, body }); let out = {}; if (req.url.startsWith('/v2/bot/profile/')) out = { displayName: 'แอดมินทดสอบ', userId: req.url.split('/').pop() }; else if (req.url === '/v2/bot/info') out = { userId: 'Ubot', basicId: '@ac711test', displayName: 'AC711 Test Bot' }; else if (req.url === '/v2/bot/channel/webhook/endpoint' && req.method === 'GET') out = stubWebhook; else if (req.url === '/v2/bot/channel/webhook/endpoint' && req.method === 'PUT') stubWebhook = { endpoint: body.endpoint, active: true }; else if (req.url === '/v2/bot/channel/webhook/test') out = { success: true, timestamp: new Date().toISOString(), statusCode: 200, reason: 'OK', detail: '200' }; res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(out)); }); });
/* Claude stub: จำลอง api.anthropic.com เก็บคำขอที่เซิร์ฟเวอร์ส่งออก (ใช้ทดสอบน้องส้ม ช่วงท้าย) */
const AI_PORT = PORT + 200; const aiOut = [];
const aiStub = http.createServer((req, res) => { let b = ''; req.on('data', d => b += d); req.on('end', () => { const body = JSON.parse(b || '{}'); aiOut.push({ path: req.url, key: req.headers['x-api-key'], body }); const last = String((body.messages || []).slice(-1)[0]?.content || ''); const text = /ส่วนลด/.test(last) ? '[[UNKNOWN]] เรื่องส่วนลดผมขอส่งให้แอดมินตอบกลับนะครับ' : '**ราคา** 18,000 บาทต่อปี ไม่รวม VAT ครับ'; res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ id: 'msg_stub', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } })); }); });
const lineSign = body => crypto.createHmac('sha256', LINE_SECRET).update(body).digest('base64');
const ENV = { ...process.env, PORT: String(PORT), DATA_DIR, JWT_SECRET: 'smoke-test-secret', ADMIN_PASSWORD: 'admin711', BASE_URL: S, SAVE_DELAY_MS: '100', LINE_CHANNEL_ACCESS_TOKEN: 'smoke-line-token', LINE_CHANNEL_SECRET: LINE_SECRET, LINE_API_BASE: `http://127.0.0.1:${LINE_PORT}` };
let proc = null; let passed = 0;

const start = (extraEnv = {}) => new Promise((res, rej) => {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...ENV, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; proc.stdout.on('data', d => { out += d; if (/Cloud: http/.test(out)) res(); }); proc.stderr.on('data', d => { const s = String(d); if (!/ExperimentalWarning|trace-warnings/.test(s)) process.stderr.write(s); });
  proc.on('exit', c => { if (c) rej(new Error('server exited ' + c)); });
  setTimeout(() => rej(new Error('server start timeout')), 20000);
});
const stop = () => new Promise(res => { if (!proc) return res(); proc.once('exit', () => res()); proc.kill('SIGTERM'); });
const api = async (method, p, body, token) => { const r = await fetch(S + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined }); const d = await r.json().catch(() => ({})); return { status: r.status, d }; };
const jwtTid = t => JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString()).tid;
const ok = (name, cond, extra = '') => { assert.ok(cond, name + (extra ? ' — ' + extra : '')); passed++; console.log('  ✔', name); };

(async () => {
  try {
    await new Promise(r => lineStub.listen(LINE_PORT, '127.0.0.1', r)); await start(); console.log('server up on', S);
    ok('health', (await api('GET', '/health')).d.ok);
    { const mf = await api('GET', '/manifest.webmanifest'); ok('PWA manifest served', mf.status === 200 && mf.d.short_name === 'AC711' && mf.d.icons.length === 3);
      const xl = await fetch(S + '/vendor/xlsx.js'); ok('SheetJS served for Excel import', xl.status === 200 && (await xl.text()).includes('XLSX'));
      const ic = await fetch(S + '/icons/apple-touch-icon.png'); ok('home-screen icon served', ic.status === 200 && ic.headers.get('content-type').startsWith('image/png') && (await ic.arrayBuffer()).byteLength > 10000); }
    ok('website content', typeof (await api('GET', '/api/platform/site')).d.brand === 'string' && (await api('GET', '/api/platform/site')).d.brand.length > 0);
    // demo
    const demo = await api('POST', '/api/ac711/auth/login', { username: 'owner', password: 'ac1234' }); ok('demo login owner/ac1234', demo.status === 200 && demo.d.user.role === 'owner');
    ok('demo has products', (await api('GET', '/api/ac711/products', null, demo.d.token)).d.length > 50);
    ok('demo is read-only for destructive actions', (await api('POST', '/api/ac711/settings/reset-demo', { scope: 'all' }, demo.d.token)).status === 403 && (await api('POST', '/api/ac711/staff', { username: 'x', password: 'x', name: 'x', role: 'pos', branch_id: 1 }, demo.d.token)).status === 403 && (await api('PUT', '/api/ac711/auth/password', { old_password: 'ac1234', new_password: 'hacked1' }, demo.d.token)).status === 403);
    ok('demo can still sell', (await api('POST', '/api/ac711/sales', { branch_id: 1, items: [{ product_id: (await api('GET', '/api/ac711/products', null, demo.d.token)).d.find(p => p.sku === '711-COMP-001').id, qty: 1 }], payment_method: 'cash', paid: 99999 }, demo.d.token)).status === 200);
    // signup
    const email = `smoke${Date.now()}@example.com`;
    const su = await api('POST', '/api/platform/signup', { form: { email, name: 'ผู้ทดสอบ', company: 'ร้านทดสอบอัตโนมัติ', phone: '0812345678', province: 'กรุงเทพ', branches: 2, biz: 'ร้านอะไหล่รถยนต์' }, consent: { terms: true, marketing: false, privacy_version: '1.0' } });
    ok('signup returns mail preview (no SMTP)', su.status === 200 && su.d.mail_preview && su.d.mail_preview.data.password, JSON.stringify(su.d).slice(0, 200));
    const pw = su.d.mail_preview.data.password; const vt = su.d.mail_preview.data.url.split('t=')[1];
    ok('login before verify is rejected', (await api('POST', '/api/ac711/auth/login', { username: email, password: pw })).status !== 200);
    const ve = await api('POST', '/api/platform/verify', { t: vt }); ok('verify email', ve.status === 200 && /^S\d{4}$/.test(ve.d.code)); const code = ve.d.code;
    ok('verify token single-use', (await api('POST', '/api/platform/verify', { t: vt })).status === 400);
    const lg = await api('POST', '/api/ac711/auth/login', { username: email, password: pw }); ok('login new tenant', lg.status === 200 && lg.d.user.plan.status === 'trial' && lg.d.user.tenant_code === code);
    const tk = lg.d.token;
    { const me0 = await api('GET', '/api/ac711/auth/me', null, tk); ok('new tenant defaults to THB', me0.d.currency === 'THB', JSON.stringify(me0.d.currency)); const pc = await api('PUT', '/api/ac711/settings', { currency: 'LAK' }, tk); const me1 = await api('GET', '/api/ac711/auth/me', null, tk); ok('store currency saved and returned by /auth/me', pc.status === 200 && me1.d.currency === 'LAK', JSON.stringify(me1.d.currency)); }
    const br = (await api('GET', '/api/ac711/branches', null, tk)).d; ok('fresh tenant: HQ + 1 branch + online', br.length === 3 && br[0].code === '0000');
    ok('fresh tenant has no products', (await api('GET', '/api/ac711/products', null, tk)).d.length === 0);
    { const g = await api('POST', '/api/ac711/groups', { code: 'ENG', name: 'ระบบเครื่องยนต์' }, tk); ok('create main category', g.status === 200 && g.d.id > 0, JSON.stringify(g.d));
      const c = await api('POST', '/api/ac711/categories', { code: 'ENG-OIL', name: 'น้ำมันเครื่อง', group_id: g.d.id }, tk); ok('create category under main category', c.status === 200 && c.d.id > 0, JSON.stringify(c.d));
      const gl = await api('GET', '/api/ac711/groups', null, tk); ok('main category counts its categories', gl.d.some(x => x.id === g.d.id && x.n === 1), JSON.stringify(gl.d).slice(0, 200));
      const b = await api('POST', '/api/ac711/brands', { name: 'Bosch', note: 'เยอรมนี' }, tk); ok('create brand', b.status === 200 && b.d.id > 0, JSON.stringify(b.d));
      const dup = await api('POST', '/api/ac711/brands', { name: 'bosch' }, tk); ok('duplicate brand name returns existing', dup.d.exists === true && dup.d.id === b.d.id, JSON.stringify(dup.d));
      const pr = await api('POST', '/api/ac711/products', { sku: 'TST-ENG-001', name: 'น้ำมันเครื่องทดสอบ', category_id: c.d.id, brand: 'Bosch', cost: 100, price_retail: 150, fitments: [], minmax: [] }, tk); ok('product created with brand', pr.status === 200, JSON.stringify(pr.d).slice(0, 120));
      const pf = await api('GET', '/api/ac711/products?group_id=' + g.d.id, null, tk); ok('products filter by main category', pf.d.length === 1 && pf.d[0].sku === 'TST-ENG-001', JSON.stringify(pf.d.map(x => x.sku)));
      const bl = await api('GET', '/api/ac711/brands', null, tk); ok('brand list counts products', bl.d.some(x => x.name === 'Bosch' && x.n === 1), JSON.stringify(bl.d).slice(0, 200));
      ok('brand in use cannot be deleted', (await api('DELETE', '/api/ac711/brands/' + b.d.id, null, tk)).status >= 400);
      ok('main category with categories cannot be deleted', (await api('DELETE', '/api/ac711/groups/' + g.d.id, null, tk)).status >= 400);
      const rn = await api('PUT', '/api/ac711/brands/' + b.d.id, { name: 'Bosch Automotive' }, tk); const p2 = await api('GET', '/api/ac711/products?q=TST-ENG', null, tk); ok('renaming a brand updates its products', rn.status === 200 && p2.d[0] && p2.d[0].brand === 'Bosch Automotive', JSON.stringify(p2.d[0] && p2.d[0].brand)); }
    ok('fresh tenant forecast works', (await api('GET', '/api/ac711/forecast/top?limit=5', null, tk)).status === 200);
    ok('cannot see demo data across tenants', (await api('GET', '/api/ac711/sales?limit=5', null, tk)).d.length === 0);
    // product + stock + sale (partial)
    const pr = await api('POST', '/api/ac711/products', { sku: 'T-001', name: 'ไส้กรองน้ำมัน', price_retail: 150, cost: 100, category_id: 1, unit: 'ชิ้น' }, tk); ok('create product', pr.status === 200, JSON.stringify(pr.d));
    const pid = pr.d.id;
    const gr = await api('POST', '/api/ac711/stock/receive', { branch_id: 1, items: [{ product_id: pid, qty: 10, cost: 100 }] }, tk); ok('receive stock creates GR awaiting approval', gr.status === 200 && gr.d.code.startsWith('GR') && (await api('GET', '/api/ac711/approvals/mine', null, tk)).d.some(a => a.status === 'pending'), JSON.stringify(gr.d));
    const op = await api('POST', '/api/ac711/import/stock-opening', { sku: 'T-001', branch_code: '0000', qty: 10, unit_cost: 100 }, tk); ok('opening stock import', op.status === 200, JSON.stringify(op.d));
    ok('opening AR/AP imports', (await api('POST', '/api/ac711/import/ar-opening', { customer_name: 'ลูกค้ายกมา', doc_no: 'OLD-1', amount: 1000 }, tk)).status === 200 && (await api('POST', '/api/ac711/import/ap-opening', { supplier_name: 'ไม่มีในระบบ', amount: 5 }, tk)).status === 400);
    const sl = await api('POST', '/api/ac711/sales', { branch_id: 1, items: [{ product_id: pid, qty: 2, price: 150 }], payment_method: 'cash', paid: 100, partial: true, customer_name: 'ลูกค้า', phone: '0899999999' }, tk);
    ok('partial sale creates balance', sl.status === 200 && sl.d.status === 'partial' && sl.d.balance === 200, JSON.stringify(sl.d));
    const rc = await api('POST', `/api/ac711/sales/${sl.d.id}/receive`, { amount: 200, method: 'cash' }, tk); ok('receive remaining → paid', rc.status === 200 && rc.d.status === 'paid' && rc.d.balance === 0, JSON.stringify(rc.d));
    const st = await api('POST', '/api/ac711/staff', { username: 'pos1', password: 'pass1234', name: 'พนักงานขาย', role: 'cashier', branch_id: 2, pin: '1111' }, tk); ok('create staff', st.status === 200, JSON.stringify(st.d));
    ok('staff login with tenant code', (await api('POST', '/api/ac711/auth/login', { username: 'pos1', password: 'pass1234', tenant: code })).status === 200);
    ok('staff list hides password and PIN', (await api('GET', '/api/ac711/staff', null, tk)).d.every(s => s.password === undefined && s.pin === undefined));
    // อู่ซ่อมรถ: ทะเบียนรถ ใบเสนอราคา/ใบรับรถ ออกบิลพร้อมค่าแรง CRM อัตโนมัติ
    const jq = await api('POST', '/api/ac711/jobs', { branch_id: 1, new_customer: { name: 'ลูกค้าอู่', phone: '0877777777' }, new_vehicle: { plate: 'ทส 1234', brand: 'Toyota', model: 'Vios', vin: 'MR053HY13K4000001' }, mileage_in: 40000, symptoms: 'แอร์ไม่เย็น', items: [{ kind: 'part', product_id: pid, qty: 1, price: 150 }, { kind: 'labor', name: 'ค่าแรงล้างตู้แอร์', qty: 1, price: 1200 }], warranty_terms: 'รับประกัน 6 เดือน', next_service_date: '2027-06-01', next_service_km: 50000 }, tk);
    ok('garage: create quote with new customer + vehicle + labor line', jq.status === 200 && /^QT/.test(jq.d.code) && jq.d.total === 1350, JSON.stringify(jq.d));
    ok('garage: vehicle registered under customer', (await api('GET', '/api/ac711/vehicles?q=' + encodeURIComponent('ทส'), null, tk)).d.some(v => v.plate === 'ทส 1234' && v.customer_name === 'ลูกค้าอู่'));
    ok('garage: invalid status transition rejected', (await api('POST', `/api/ac711/jobs/${jq.d.id}/status`, { status: 'ready' }, tk)).status === 400);
    const rcv = await api('POST', `/api/ac711/jobs/${jq.d.id}/status`, { status: 'received', mileage_in: 40100 }, tk); ok('garage: receive vehicle issues JO code', rcv.status === 200 && /^JO/.test(rcv.d.job_code));
    const qBefore = (await api('GET', '/api/ac711/products?branch_id=1&q=T-001', null, tk)).d[0].qty;
    const bill = await api('POST', `/api/ac711/jobs/${jq.d.id}/bill`, { payment_method: 'cash', paid: 2000 }, tk); const qAfter = (await api('GET', '/api/ac711/products?branch_id=1&q=T-001', null, tk)).d[0].qty;
    ok('garage: bill job → sale, part issued from stock, labor not stocked', bill.status === 200 && bill.d.total === 1350 && qAfter === qBefore - 1, JSON.stringify(bill.d));
    const jsale = (await api('GET', '/api/ac711/sales/' + bill.d.id, null, tk)).d; ok('garage: receipt carries warranty + next service + labor line', !!jsale.job && jsale.job.warranty_terms === 'รับประกัน 6 เดือน' && jsale.job.next_service_date === '2027-06-01' && jsale.items.some(i => i.kind === 'labor' && i.product_id === null));
    const auto = (await api('GET', '/api/ac711/crm/tasks?status=open&customer_id=' + jsale.customer_id, null, tk)).d; ok('CRM: auto follow-up + service reminder created on billing', auto.some(t => t.type === 'followup' && t.auto) && auto.some(t => t.type === 'reminder' && t.auto), JSON.stringify(auto.map(t => t.type)));
    ok('garage: job locked after billing except warranty/next-service terms', (await api('PUT', `/api/ac711/jobs/${jq.d.id}`, { symptoms: 'x' }, tk)).status === 400 && (await api('PUT', `/api/ac711/jobs/${jq.d.id}/terms`, { next_service_km: 55000 }, tk)).status === 200);
    const ct = await api('POST', '/api/ac711/crm', { customer_id: jsale.customer_id, type: 'call', subject: 'โทรตาม', due_at: '2026-12-01' }, tk); const cd = await api('PUT', `/api/ac711/crm/${ct.d.id}`, { done: 1, outcome: 'เรียบร้อย' }, tk);
    ok('CRM: task create/close keeps change log', ct.status === 200 && cd.d.task.done === 1 && (await api('GET', '/api/ac711/crm/' + ct.d.id, null, tk)).d.log.length >= 2);
    // งานรับประกัน/เคลม: VIN บังคับ, เคลมจากงานซ่อม, ปิดงานตัดสต็อก+ลงบัญชี, เครดิตผู้จำหน่าย
    ok('garage: vehicle without VIN is rejected', (await api('POST', '/api/ac711/vehicles', { customer_id: jsale.customer_id, plate: 'ไม่มีวิน 1' }, tk)).status === 400);
    const wc = await api('POST', '/api/ac711/claims', { job_id: jq.d.id, mileage_in: 41000, reported: 'ตู้แอร์มีกลิ่นอีก', items: [{ kind: 'part', product_id: pid, qty: 1, to_supplier: 1 }, { kind: 'labor', name: 'ค่าแรงภายใน', qty: 1, cost: 100 }] }, tk);
    ok('claim: create from billed job with warranty check', wc.status === 200 && /^WC/.test(wc.d.code) && (await api('GET', '/api/ac711/claims/' + wc.d.id, null, tk)).d.warranty.in_warranty === true, JSON.stringify(wc.d));
    ok('claim: cannot close before approval', (await api('POST', `/api/ac711/claims/${wc.d.id}/close`, {}, tk)).status === 400);
    ok('claim: approve needs diagnosis', (await api('POST', `/api/ac711/claims/${wc.d.id}/status`, { status: 'approved' }, tk)).status === 400 && (await api('POST', `/api/ac711/claims/${wc.d.id}/status`, { status: 'approved', diagnosis: 'ชำรุดจากโรงงาน' }, tk)).status === 200);
    const qc = (await api('GET', '/api/ac711/products?branch_id=1&q=T-001', null, tk)).d[0].qty; const cl = await api('POST', `/api/ac711/claims/${wc.d.id}/close`, {}, tk); const qc2 = (await api('GET', '/api/ac711/products?branch_id=1&q=T-001', null, tk)).d[0].qty;
    ok('claim: close issues stock free of charge and posts warranty expense', cl.status === 200 && cl.d.status === 'done' && qc2 === qc - 1 && cl.d.cost_parts === 100 && /^JV/.test(cl.d.entry_code), JSON.stringify(cl.d));
    const sup = await api('POST', '/api/ac711/suppliers', { name: 'ผู้จำหน่ายเคลม', phone: '', email: '', address: '', lead_days: 3, payment_terms: '', credit_days: 30, tax_id: '', contact: '', vat_registered: 1, wht_rate: 0 }, tk);
    const ss = await api('POST', `/api/ac711/claims/${wc.d.id}/supplier`, { status: 'sent', supplier_id: sup.d.id, item_idx: [0], ref: 'CLM-1' }, tk); const sa = await api('POST', `/api/ac711/claims/${wc.d.id}/supplier`, { status: 'accepted', result: 'credit', credit_amount: 80 }, tk);
    ok('claim: supplier claim sent → credit recorded as AP credit + journal', ss.status === 200 && sa.status === 200 && sa.d.supplier.credit_amount === 80 && (await api('GET', '/api/ac711/finance/ap?status=credit', null, tk)).d.some(x => x.ref_code === wc.d.code && x.amount === -80));
    ok('claim: CRM follow-up auto-created + summary', (await api('GET', '/api/ac711/crm/tasks?status=open&customer_id=' + jsale.customer_id, null, tk)).d.some(t => t.claim_id === wc.d.id) && (await api('GET', '/api/ac711/claims/summary', null, tk)).d.done_month === 1);
    ok('CRM: customer 360 timeline + stats', (await api('GET', '/api/ac711/crm/customers/' + jsale.customer_id, null, tk)).d.timeline.length >= 3 && (await api('GET', '/api/ac711/crm/stats', null, tk)).d.open >= 2);
    { const { DatabaseSync } = require('node:sqlite'); const rdb = new DatabaseSync(path.join(DATA_DIR, 'platform.db'), { readOnly: true }); await new Promise(r => setTimeout(r, 400)); const row = rdb.prepare('SELECT json FROM tenant_data WHERE tenant_id = ?').get(lg.d.user ? (jwtTid(tk)) : ''); rdb.close(); const staff = row ? JSON.parse(row.json).staff : []; ok('passwords persisted as bcrypt hashes', staff.length >= 2 && staff.every(s => /^\$2[aby]\$/.test(s.password)), JSON.stringify(staff.map(s => s.password && s.password.slice(0, 4)))); }
    const posTk = (await api('POST', '/api/ac711/auth/login', { username: 'pos1', password: 'pass1234', tenant: code })).d.token;
    ok('non-owner cannot create staff or promote self', (await api('POST', '/api/ac711/staff', { username: 'evil', password: 'evil1234', name: 'x', role: 'owner', branch_id: 1 }, posTk)).status === 403 && (await api('PUT', '/api/ac711/staff/2', { role: 'owner' }, posTk)).status === 403);
    ok('owner cannot be demoted by hq via PUT', (await api('PUT', '/api/ac711/staff/1', { role: 'pos' }, posTk)).status === 403);
    ok('PIN: empty/short pin rejected, default owner pin not set', (await api('POST', '/api/ac711/auth/pin', { username: email, pin: '' }, posTk)).status === 401 && (await api('POST', '/api/ac711/auth/pin', { username: email, pin: '1234' }, posTk)).status === 401);
    ok('non-owner cannot file payment notice or read plan', (await api('POST', '/api/platform/payments', { amount: 1, date: '2026-01-01' }, posTk)).status === 403 && (await api('GET', '/api/platform/me/plan', null, posTk)).status === 403);
    ok('cross-tenant: demo token cannot read this tenant', !(await api('GET', '/api/ac711/staff', null, demo.d.token)).d.some(s => s.username === email));
    { const fd = new FormData(); fd.append('image', new Blob(['<script>alert(1)</script>'], { type: 'image/png' }), 'x.html'); const r = await fetch(S + '/api/ac711/upload', { method: 'POST', headers: { authorization: 'Bearer ' + tk }, body: fd }); const d = await r.json(); ok('upload stores image extension only (no .html)', r.status === 200 && /\.png$/.test(d.url), JSON.stringify(d)); const fd2 = new FormData(); fd2.append('image', new Blob(['<svg/>'], { type: 'image/svg+xml' }), 'x.svg'); ok('svg upload rejected', (await fetch(S + '/api/ac711/upload', { method: 'POST', headers: { authorization: 'Bearer ' + tk }, body: fd2 })).status !== 200); }
    ok('bad JSON body → JSON error', (await fetch(S + '/api/ac711/products', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tk }, body: '{bad' })).headers.get('content-type').includes('json'));
    ok('export all (owner)', Object.keys((await api('GET', '/api/ac711/export/all', null, tk)).d.tables).length > 20);
    const backup = (await api('GET', '/api/ac711/export/all', null, tk)).d;
    // restart → persistence
    await new Promise(r => setTimeout(r, 400)); await stop(); await start();
    const lg2 = await api('POST', '/api/ac711/auth/login', { username: email, password: pw }); ok('login after restart', lg2.status === 200); const tk2 = lg2.d.token;
    ok('data persisted across restart (products, brands, main categories, 2 sales, job + vehicle + CRM)', (await api('GET', '/api/ac711/products', null, tk2)).d.length === 2 && (await api('GET', '/api/ac711/brands', null, tk2)).d.some(x => x.name === 'Bosch Automotive') && (await api('GET', '/api/ac711/groups', null, tk2)).d.some(x => x.code === 'ENG' && x.n === 1) && (await api('GET', '/api/ac711/sales?limit=5', null, tk2)).d.length === 2 && (await api('GET', '/api/ac711/jobs?status=billed', null, tk2)).d.length === 1 && (await api('GET', '/api/ac711/vehicles', null, tk2)).d.length === 1 && (await api('GET', '/api/ac711/crm/tasks?status=all', null, tk2)).d.length >= 3 && (await api('GET', '/api/ac711/claims', null, tk2)).d.length === 1);
    ok('staff persisted (login with code)', (await api('POST', '/api/ac711/auth/login', { username: 'pos1', password: 'pass1234', tenant: code })).status === 200);
    // restore from backup
    ok('reset all data', (await api('POST', '/api/ac711/settings/reset-demo', { scope: 'all' }, tk2)).status === 200 && (await api('GET', '/api/ac711/products', null, tk2)).d.length === 0);
    const rs = await api('POST', '/api/ac711/settings/restore', backup, tk2); ok('restore from backup', rs.status === 200 && (await api('GET', '/api/ac711/products', null, tk2)).d.length === 2 && (await api('GET', '/api/ac711/brands', null, tk2)).d.some(x => x.name === 'Bosch Automotive'), JSON.stringify(rs.d));
    // admin
    const ad = await api('POST', '/api/platform/admin/login', { user: 'admin', password: 'admin711' }); ok('admin login', ad.status === 200); const at = ad.d.token;
    ok('admin login wrong password', (await api('POST', '/api/platform/admin/login', { user: 'admin', password: 'x' })).status === 401);
    // ลืมรหัสแอดมิน: เปลี่ยนรหัสในคอนโซล แล้วบังคับรีเซ็ตด้วย ADMIN_RESET=1 + ADMIN_PASSWORD ตอนเริ่มเซิร์ฟเวอร์
    ok('admin can change own password', (await api('PUT', '/api/platform/admin/password', { password: 'forgotten-pass-99' }, at)).status === 200);
    ok('old admin password rejected after change', (await api('POST', '/api/platform/admin/login', { user: 'admin', password: 'admin711' })).status === 401);
    await stop(); await start({ ADMIN_RESET: '1', ADMIN_PASSWORD: 'recovered-pass-12' });
    ok('ADMIN_RESET=1 forces the admin password to ADMIN_PASSWORD', (await api('POST', '/api/platform/admin/login', { user: 'admin', password: 'recovered-pass-12' })).status === 200);
    await stop(); await start();
    ok('without ADMIN_RESET the recovered password is kept (env ADMIN_PASSWORD does not override)', (await api('POST', '/api/platform/admin/login', { user: 'admin', password: 'recovered-pass-12' })).status === 200);
    { const ad2 = await api('POST', '/api/platform/admin/login', { user: 'admin', password: 'recovered-pass-12' }); ok('restore admin password for remaining checks', (await api('PUT', '/api/platform/admin/password', { password: 'admin711' }, ad2.d.token)).status === 200); }
    const tl = (await api('GET', '/api/platform/admin/tenants', null, at)).d; const t = tl.find(x => x.code === code); ok('admin sees tenant', !!t && !tl.some(x => x.id === 'demo'));
    ok('admin lock', (await api('POST', `/api/platform/admin/tenants/${t.id}/lock`, {}, at)).status === 200);
    const locked = await api('GET', '/api/ac711/products', null, tk2); ok('locked tenant gets 402 with plan', locked.status === 402 && locked.d.plan && locked.d.plan.status === 'locked');
    const lg3 = await api('POST', '/api/ac711/auth/login', { username: email, password: pw }); ok('locked login → 402 + billing token', lg3.status === 402 && lg3.d.billing_token);
    ok('billing token cannot use shop API', (await api('GET', '/api/ac711/products', null, lg3.d.billing_token)).status === 401);
    const pay = await api('POST', '/api/platform/payments', { amount: 19260, date: '2026-09-27', method: 'transfer', ref: '1234' }, lg3.d.billing_token); ok('payment notice with billing token', pay.status === 200, JSON.stringify(pay.d));
    ok('duplicate payment notice blocked', (await api('POST', '/api/platform/payments', { amount: 19260, date: '2026-09-27' }, lg3.d.billing_token)).status === 409);
    ok('admin unlock', (await api('POST', `/api/platform/admin/tenants/${t.id}/unlock`, {}, at)).status === 200);
    const ap = await api('POST', `/api/platform/admin/payments/${pay.d.id}/approve`, {}, at); ok('approve → annual + invoice', ap.status === 200 && /^INV-/.test(ap.d.invoice_no), JSON.stringify(ap.d));
    const plan = (await api('GET', '/api/platform/me/plan', null, tk2)).d; ok('plan is annual with invoice', plan.status === 'annual' && plan.invoices.length === 1);
    const inv = await fetch(`${S}/api/platform/invoices/${ap.d.invoice_no}?token=${tk2}`); ok('invoice HTML for tenant', inv.status === 200 && (await inv.text()).includes('ใบกำกับภาษี'));
    ok('invoice denied for other tenant', (await fetch(`${S}/api/platform/invoices/${ap.d.invoice_no}?token=${demo.d.token}`)).status === 403);
    ok('usage log recorded', (await api('GET', '/api/platform/admin/usage?days=1', null, at)).d.length > 5);
    ok('admin stats', (await api('GET', '/api/platform/admin/stats', null, at)).d.total >= 1);
    { const st = (await api('GET', '/api/platform/admin/storage', null, at)).d; ok('admin storage status', typeof st.persistent === 'boolean' && st.db && st.db.size > 0 && st.data_dir.length > 0); }
    ok('reset password by admin', /^[A-Za-z0-9]{8}$/.test((await api('POST', `/api/platform/admin/tenants/${t.id}/reset-password`, {}, at)).d.password));
    ok('forgot password (unknown email is silent)', (await api('POST', '/api/platform/forgot', { email: 'nobody@example.com' })).d.ok);
    const fg = await api('POST', '/api/platform/forgot', { email }); const rt = fg.d.mail_preview.data.url.split('t=')[1];
    ok('reset password via link', (await api('POST', '/api/platform/reset', { t: rt, password: 'newpass123' })).status === 200 && (await api('POST', '/api/ac711/auth/login', { username: email, password: 'newpass123' })).status === 200);
    ok('delete tenant', (await api('POST', `/api/platform/admin/tenants/${t.id}/delete`, {}, at)).status === 200 && (await api('POST', '/api/ac711/auth/login', { username: email, password: 'newpass123' })).status === 401);
    { const su2 = await api('POST', '/api/platform/signup', { form: { email: 'after-delete' + Date.now() + '@example.com', name: 'ข', company: 'ร้านหลังลบ', phone: '0812345678', province: 'x', branches: 1 }, consent: { terms: true } }); ok('signup still works after a tenant was deleted', su2.status === 200 && /^S\d{4}$/.test(su2.d.mail_preview.data.code), JSON.stringify(su2.d).slice(0, 120)); }
    { const em = 'annual-first' + Date.now() + '@example.com'; const su3 = await api('POST', '/api/platform/signup', { form: { email: em, name: 'ค', company: 'ร้านอนุมัติก่อนยืนยัน', phone: '0812345678', province: 'x', branches: 1 }, consent: { terms: true } });
      const t3 = (await api('GET', '/api/platform/admin/tenants', null, at)).d.find(x => x.owner_email === em); ok('unverified sign-up listed as pending', t3 && t3.status[0] === 'pending');
      ok('admin activates annual before email verification', (await api('POST', `/api/platform/admin/tenants/${t3.id}/activate`, {}, at)).status === 200);
      const vt3 = su3.d.mail_preview.data.url.split('t=')[1]; ok('verify after activation keeps annual plan', (await api('POST', '/api/platform/verify', { t: vt3 })).status === 200 && (await api('GET', '/api/platform/admin/tenants', null, at)).d.find(x => x.owner_email === em).status[0] === 'annual'); }
    // ---------- โหมดแอดมินอนุมัติก่อนเข้าใช้ + ผูก LINE ----------
    { ok('site exposes line_configured', (await api('GET', '/api/platform/site')).d.line_configured === true);
      ok('admin sets signup_mode=approve + LINE OA', (await api('PUT', '/api/platform/admin/site', { signup_mode: 'approve', line_oa_id: '@ac711test' }, at)).status === 200 && (await api('GET', '/api/platform/site')).d.signup_mode === 'approve');
      const em = 'approve-me' + Date.now() + '@example.com';
      const su = await api('POST', '/api/platform/signup', { form: { email: em, name: 'ผู้รออนุมัติ', company: 'ร้านรออนุมัติ', phone: '0899999999', province: 'x', branches: 1 }, consent: { terms: true } });
      ok('approve-mode signup returns credentials on screen + LINE code, no mail preview', su.status === 200 && su.d.mode === 'approve' && su.d.credentials?.password && /^AC-[A-Z2-9]{6}$/.test(su.d.line?.code || '') && su.d.line.add_url.includes('line.me') && !su.d.mail_preview, JSON.stringify(su.d).slice(0, 200));
      const lg = await api('POST', '/api/ac711/auth/login', { username: em, password: su.d.credentials.password });
      ok('login blocked while awaiting approval (403 pending_approval)', lg.status === 403 && lg.d.pending_approval === true, JSON.stringify(lg.d));
      const row = () => api('GET', '/api/platform/admin/tenants', null, at).then(r => r.d.find(x => x.owner_email === em));
      ok('admin list shows status approve', (await row()).status[0] === 'approve' && (await row()).approval === 'pending');
      ok('admin stats count pending approvals', (await api('GET', '/api/platform/admin/stats', null, at)).d.total >= 1);
      // LINE webhook: ลายเซ็นผิด → 401, ถูก → ผูกบัญชี + ตอบรหัสผ่าน
      const evBody = JSON.stringify({ events: [{ type: 'message', replyToken: 'rt-1', source: { type: 'user', userId: 'Uline123' }, message: { type: 'text', text: 'รหัส ' + su.d.line.code.toLowerCase() } }] });
      const bad1 = await fetch(S + '/api/platform/line/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-line-signature': 'nope' }, body: evBody }); ok('LINE webhook rejects bad signature', bad1.status === 401);
      const okw = await fetch(S + '/api/platform/line/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-line-signature': lineSign(evBody) }, body: evBody }); ok('LINE webhook accepts signed request', okw.status === 200);
      await new Promise(r => setTimeout(r, 900));
      const rp = lineOut.find(x => x.path === '/v2/bot/message/reply' && x.body.replyToken === 'rt-1');
      ok('LINE reply contains new password + pending notice', !!rp && rp.auth === 'Bearer smoke-line-token' && /รหัสผ่านใหม่: \S+/.test(rp.body.messages[0].text) && /รอผู้ให้บริการ/.test(rp.body.messages[0].text), rp && rp.body.messages[0].text.slice(0, 120));
      const linePw = rp.body.messages[0].text.match(/รหัสผ่านใหม่: (\S+)/)[1];
      ok('tenant row shows LINE linked', !!(await row()).user.line_user_id);
      ok('still blocked before approval even with LINE password', (await api('POST', '/api/ac711/auth/login', { username: em, password: linePw })).status === 403);
      const t = await row(); const apr = await api('POST', `/api/platform/admin/tenants/${t.id}/approve`, {}, at);
      ok('admin approve → trial opened + LINE push', apr.status === 200 && apr.d.until && apr.d.line_sent === true, JSON.stringify(apr.d));
      const push = lineOut.find(x => x.path === '/v2/bot/message/push' && x.body.to === 'Uline123'); ok('LINE push says activated', !!push && /เปิดใช้งาน/.test(push.body.messages[0].text));
      ok('status trial after approval', (await row()).status[0] === 'trial');
      const lg2 = await api('POST', '/api/ac711/auth/login', { username: em, password: linePw }); ok('login works with LINE-delivered password after approval', lg2.status === 200 && lg2.d.user.role === 'owner', JSON.stringify(lg2.d).slice(0, 120));
      // ยืนยันผ่าน LINE แทนอีเมล (โหมด email)
      ok('admin restores signup_mode=email', (await api('PUT', '/api/platform/admin/site', { signup_mode: 'email' }, at)).status === 200);
      const em2 = 'line-verify' + Date.now() + '@example.com'; const su2 = await api('POST', '/api/platform/signup', { form: { email: em2, name: 'ล', company: 'ร้านยืนยันทางไลน์', phone: '0811111111', province: 'x', branches: 1 }, consent: { terms: true } });
      ok('email-mode signup still offers LINE code', su2.status === 200 && su2.d.mode === 'email' && su2.d.mail_preview && /^AC-/.test(su2.d.line?.code || ''));
      const ev2 = JSON.stringify({ events: [{ type: 'follow', replyToken: 'rt-f', source: { userId: 'Uline999' } }, { type: 'message', replyToken: 'rt-2', source: { userId: 'Uline999' }, message: { type: 'text', text: su2.d.line.code } }] });
      await fetch(S + '/api/platform/line/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-line-signature': lineSign(ev2) }, body: ev2 }); await new Promise(r => setTimeout(r, 400));
      const rp2 = lineOut.find(x => x.body.replyToken === 'rt-2'); const pw2 = rp2 && (rp2.body.messages[0].text.match(/รหัสผ่านใหม่: (\S+)/) || [])[1];
      ok('follow event gets welcome reply', lineOut.some(x => x.body.replyToken === 'rt-f' && /AC-XXXXXX/.test(x.body.messages[0].text)));
      ok('LINE code verifies the account instead of email → login OK', !!pw2 && (await api('POST', '/api/ac711/auth/login', { username: em2, password: pw2 })).status === 200);
      const t2 = (await api('GET', '/api/platform/admin/tenants', null, at)).d.find(x => x.owner_email === em2); ok('LINE-verified tenant is on trial', t2.status[0] === 'trial' && t2.user.line_user_id === 'Uline999');
      await new Promise(r => setTimeout(r, 300)); const reg = lineOut.find(x => x.method === 'PUT' && x.path === '/v2/bot/channel/webhook/endpoint'); ok('server registered its webhook URL with LINE at startup', !!reg && reg.body.endpoint === S + '/api/platform/line/webhook', JSON.stringify(reg?.body));
      const lst = await api('GET', '/api/platform/admin/line/status', null, at); ok('admin LINE status: bot name + webhook endpoint', lst.status === 200 && lst.d.bot.name === 'AC711 Test Bot' && lst.d.webhook.endpoint === S + '/api/platform/line/webhook' && lst.d.webhook.active === true, JSON.stringify(lst.d));
      const lsu = await api('POST', '/api/platform/admin/line/setup', {}, at); ok('admin LINE setup: webhook test succeeds', lsu.status === 200 && lsu.d.setup.test.success === true && lsu.d.setup.endpoint === S + '/api/platform/line/webhook', JSON.stringify(lsu.d.setup));
      ok('default site config carries LINE ID @ac711', require('../src/site-defaults.json').line_oa_id === '@ac711');
      ok('unknown code gets a help reply', await (async () => { const ev3 = JSON.stringify({ events: [{ type: 'message', replyToken: 'rt-3', source: { userId: 'Unew' }, message: { type: 'text', text: 'hello' } }] }); await fetch(S + '/api/platform/line/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-line-signature': lineSign(ev3) }, body: ev3 }); await new Promise(r => setTimeout(r, 300)); return lineOut.some(x => x.body.replyToken === 'rt-3' && /ไม่พบรหัส/.test(x.body.messages[0].text)); }));
    }
    // ---------- จำกัดจำนวนผู้ใช้ต่อร้าน (ค่าเริ่มต้น 10) ----------
    { const em = 'limit' + Date.now() + '@example.com'; const su = await api('POST', '/api/platform/signup', { form: { email: em, name: 'ล', company: 'ร้านทดสอบลิมิต', phone: '0811111111', province: 'x', branches: 1 }, consent: { terms: true } });
      await api('POST', '/api/platform/verify', { t: su.d.mail_preview.data.url.split('t=')[1] }); const tk = (await api('POST', '/api/ac711/auth/login', { username: em, password: su.d.mail_preview.data.password })).d.token;
      const lim0 = (await api('GET', '/api/ac711/staff/limit', null, tk)).d; ok('staff limit endpoint: default 10, owner counts as 1', lim0.max_users === 10 && lim0.used === 1, JSON.stringify(lim0));
      ok('plan carries max_users', (await api('GET', '/api/ac711/auth/me', null, tk)).d.user.plan.max_users === 10);
      let made = 0; for (let i = 1; i <= 9; i++) { const r = await api('POST', '/api/ac711/staff', { username: 'user' + i, password: 'pass1234', name: 'ผู้ใช้ ' + i, role: 'cashier', branch_id: 1 }, tk); if (r.status === 200) made++; }
      ok('can add staff up to 10 users in total', made === 9 && (await api('GET', '/api/ac711/staff/limit', null, tk)).d.used === 10);
      const over = await api('POST', '/api/ac711/staff', { username: 'user10', password: 'pass1234', name: 'เกิน', role: 'cashier', branch_id: 1 }, tk); ok('11th user rejected with 403 + message', over.status === 403 && /สูงสุด 10/.test(over.d.error || over.d.message || JSON.stringify(over.d)), JSON.stringify(over.d));
      const staff = (await api('GET', '/api/ac711/staff', null, tk)).d; const u9 = staff.find(x => x.username === 'user9');
      ok('deactivate frees a seat', (await api('PUT', `/api/ac711/staff/${u9.id}`, { active: 0 }, tk)).status === 200 && (await api('POST', '/api/ac711/staff', { username: 'user10', password: 'pass1234', name: 'แทน', role: 'cashier', branch_id: 1 }, tk)).status === 200);
      ok('reactivating when full is rejected', (await api('PUT', `/api/ac711/staff/${u9.id}`, { active: 1 }, tk)).status === 403);
      const t = (await api('GET', '/api/platform/admin/tenants', null, at)).d.find(x => x.owner_email === em); const det = await api('GET', '/api/platform/admin/tenants/' + t.id, null, at);
      ok('admin detail shows users_used/max_users', det.d.users_used === 10 && det.d.max_users === 10 && det.d.max_users_custom === null, JSON.stringify([det.d.users_used, det.d.max_users]));
      const mu = await api('POST', `/api/platform/admin/tenants/${t.id}/max-users`, { n: 12 }, at); ok('admin raises limit to 12 for this shop', mu.status === 200 && mu.d.max_users === 12);
      ok('reactivation works after raising the limit', (await api('PUT', `/api/ac711/staff/${u9.id}`, { active: 1 }, tk)).status === 200 && (await api('GET', '/api/ac711/staff/limit', null, tk)).d.max_users === 12);
      ok('admin site default max_users saved', (await api('PUT', '/api/platform/admin/site', { max_users: 15 }, at)).status === 200 && (await api('GET', '/api/platform/site')).d.max_users === 15);
      ok('shop-specific limit overrides the new default', (await api('GET', '/api/ac711/staff/limit', null, tk)).d.max_users === 12);
      ok('reset shop limit → follows default', (await api('POST', `/api/platform/admin/tenants/${t.id}/max-users`, { n: 0 }, at)).d.max_users === 15 && (await api('GET', '/api/ac711/staff/limit', null, tk)).d.max_users === 15);
      await api('PUT', '/api/platform/admin/site', { max_users: 10 }, at); }
    // ---------- น้องส้ม: ผูก LINE แอดมิน, การ์ดอนุมัติ, AI แชต, สอนคำตอบ ----------
    { const sleep = ms => new Promise(r => setTimeout(r, ms));
      const hook = async (...events) => { const b = JSON.stringify({ events }); const r = await fetch(S + '/api/platform/line/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-line-signature': lineSign(b) }, body: b }); await sleep(450); return r.status; };
      const msgEv = (rt, uid, text) => ({ type: 'message', replyToken: rt, source: { type: 'user', userId: uid }, message: { type: 'text', text } });
      const pbEv = (rt, uid, data) => ({ type: 'postback', replyToken: rt, source: { type: 'user', userId: uid }, postback: { data } });
      const replyOf = rt => lineOut.find(x => x.path === '/v2/bot/message/reply' && x.body.replyToken === rt)?.body.messages || [];
      const flexData = m => JSON.stringify(m || {});
      const pushesTo = uid => lineOut.filter(x => x.path === '/v2/bot/message/push' && x.body.to === uid).map(x => x.body.messages[0]);
      const ADM = 'Uadmin001';
      const ov0 = await api('GET', '/api/platform/admin/bot', null, at); ok('bot overview: enabled, no AI key, no admins', ov0.status === 200 && ov0.d.enabled === true && ov0.d.ai_ready === false && ov0.d.admins.length === 0 && ov0.d.guide_loaded === true && ov0.d.name === 'น้องส้ม', JSON.stringify(ov0.d).slice(0, 200));
      ok('bot overview needs admin token', (await api('GET', '/api/platform/admin/bot')).status === 401);
      ok('site: chat hidden while no AI key and nothing taught', (await api('GET', '/api/platform/site')).d.bot.enabled === false);
      const ac = await api('POST', '/api/platform/admin/bot/admin-code', {}, at); ok('admin LINE link code is 6 digits', ac.status === 200 && /^\d{6}$/.test(ac.d.code) && ac.d.minutes === 15);
      const wrongCode = ac.d.code === '000000' ? '111111' : '000000';
      await hook(msgEv('rt-a1', ADM, 'แอดมิน ' + wrongCode)); ok('wrong admin code rejected', /ไม่ถูกต้องหรือหมดอายุ/.test(replyOf('rt-a1')[0]?.text || '') && (await api('GET', '/api/platform/admin/bot', null, at)).d.admins.length === 0);
      await hook(msgEv('rt-a2', ADM, 'admin ' + ac.d.code)); const ov1 = (await api('GET', '/api/platform/admin/bot', null, at)).d;
      ok('correct admin code links this LINE as admin (with display name)', /ผูก LINE นี้เป็นแอดมิน/.test(replyOf('rt-a2')[0]?.text || '') && ov1.admins.length === 1 && ov1.admins[0].id === ADM && ov1.admins[0].name === 'แอดมินทดสอบ', JSON.stringify(ov1.admins));
      await hook(msgEv('rt-a3', 'Uother', 'แอดมิน ' + ac.d.code)); ok('admin code is single-use', /ไม่ถูกต้องหรือหมดอายุ/.test(replyOf('rt-a3')[0]?.text || '') && (await api('GET', '/api/platform/admin/bot', null, at)).d.admins.length === 1);
      const tst = await api('POST', '/api/platform/admin/bot/test', {}, at); ok('test card pushed to admin LINE', tst.d.ok === true && pushesTo(ADM).some(m => m.type === 'flex' && /ทดสอบการแจ้งเตือน/.test(m.altText)));
      // ผู้สมัครใหม่ (โหมดอนุมัติ) → การ์ดเข้า LINE แอดมิน → กดอนุมัติ → ยืนยัน → เปิดใช้งาน
      await api('PUT', '/api/platform/admin/site', { signup_mode: 'approve' }, at);
      const em = 'botflow' + Date.now() + '@example.com'; const su = await api('POST', '/api/platform/signup', { form: { email: em, name: 'คุณบอท', company: 'ร้านทดสอบการ์ด', phone: '0822222222', province: 'กรุงเทพ', branches: 2 }, consent: { terms: true } }); await sleep(300);
      const row = async () => (await api('GET', '/api/platform/admin/tenants', null, at)).d.find(x => x.owner_email === em); const tid = (await row()).id;
      const sc = pushesTo(ADM).find(m => m.type === 'flex' && /ร้านทดสอบการ์ด/.test(m.altText)); ok('new signup → card with approve button pushed to admin', !!sc && flexData(sc).includes('act=ta&id=' + tid) && /รออนุมัติ/.test(sc.altText), sc && sc.altText);
      await hook(pbEv('rt-p0', 'Uother', 'act=ta!&id=' + tid)); ok('postback from non-admin is refused', /เฉพาะบัญชี LINE ที่ผูกเป็นแอดมิน/.test(replyOf('rt-p0')[0]?.text || '') && (await row()).status[0] === 'approve');
      await hook(pbEv('rt-p1', ADM, 'act=ta&id=' + tid)); ok('approve button asks for confirmation first (nothing changes yet)', replyOf('rt-p1')[0]?.type === 'flex' && flexData(replyOf('rt-p1')[0]).includes('act=ta!&id=' + tid) && (await row()).status[0] === 'approve');
      await hook(pbEv('rt-p1x', ADM, 'act=x')); ok('cancel button changes nothing', /ยกเลิกแล้ว/.test(replyOf('rt-p1x')[0]?.text || '') && (await row()).status[0] === 'approve');
      await hook(pbEv('rt-p2', ADM, 'act=ta!&id=' + tid)); ok('confirm → tenant on trial + result reply', /เปิดใช้งาน ร้านทดสอบการ์ด แล้ว/.test(replyOf('rt-p2')[0]?.text || '') && (await row()).status[0] === 'trial', replyOf('rt-p2')[0]?.text);
      await hook(pbEv('rt-p3', ADM, 'act=ta!&id=' + tid)); ok('pressing confirm again is harmless', /เปิดใช้งานไปแล้ว/.test(replyOf('rt-p3')[0]?.text || ''));
      await api('PUT', '/api/platform/admin/site', { signup_mode: 'email' }, at);
      // แจ้งชำระเงิน → การ์ด → อนุมัติจาก LINE → รายปี + ใบกำกับภาษี
      const otk = (await api('POST', '/api/ac711/auth/login', { username: em, password: su.d.credentials.password })).d.token;
      const slip = 'data:image/jpeg;base64,' + Buffer.from('fake-jpeg-bytes').toString('base64');
      const pay = await api('POST', '/api/platform/payments', { amount: 19260, date: '2026-12-09', method: 'โอน', ref: 'REF-BOT', slip }, otk); await sleep(300);
      const pc = pushesTo(ADM).find(m => m.type === 'flex' && /แจ้งชำระเงิน/.test(m.altText) && /ร้านทดสอบการ์ด/.test(m.altText)); ok('payment notice → card with approve/reject pushed to admin', pay.status === 200 && !!pc && flexData(pc).includes('act=pa&id=' + pay.d.id) && flexData(pc).includes('act=pr&id=' + pay.d.id) && /19,260/.test(pc.altText), pc && pc.altText);
      const jwtLib = require('jsonwebtoken'); const k = jwtLib.sign({ slip: pay.d.id }, 'smoke-test-secret', { expiresIn: '1h' });
      ok('slip link: bad signature → 403', (await fetch(`${S}/api/platform/line/slip/${pay.d.id}?k=nope`)).status === 403);
      { const r = await fetch(`${S}/api/platform/line/slip/${pay.d.id}?k=${k}`); ok('slip link: signed → image', r.status === 200 && /image\/jpeg/.test(r.headers.get('content-type')) && Buffer.from(await r.arrayBuffer()).toString() === 'fake-jpeg-bytes'); }
      await hook(pbEv('rt-y1', ADM, 'act=pa&id=' + pay.d.id)); ok('payment approve asks for confirmation first', replyOf('rt-y1')[0]?.type === 'flex' && flexData(replyOf('rt-y1')[0]).includes('act=pa!&id=' + pay.d.id) && (await api('GET', '/api/platform/admin/payments?f=pending', null, at)).d.some(p => p.id === pay.d.id));
      await hook(pbEv('rt-y2', ADM, 'act=pa!&id=' + pay.d.id)); const r2 = await row();
      ok('confirm → annual plan + tax invoice issued', /INV-\d{6}-\d{4}/.test(replyOf('rt-y2')[0]?.text || '') && r2.status[0] === 'annual' && (await api('GET', '/api/platform/admin/tenants/' + tid, null, at)).d.invoices.length === 1, replyOf('rt-y2')[0]?.text);
      await hook(pbEv('rt-y3', ADM, 'act=pa!&id=' + pay.d.id)); ok('approving the same payment twice does not issue a second invoice', /อนุมัติไปแล้ว/.test(replyOf('rt-y3')[0]?.text || '') && (await api('GET', '/api/platform/admin/tenants/' + tid, null, at)).d.invoices.length === 1);
      ok('LINE approvals are in the usage log', (await api('GET', '/api/platform/admin/usage?days=1', null, at)).d.some(l => /^LINE:/.test(l.user) && l.type === 'admin_activate'));
      // คำสั่งแอดมินในแชต
      await hook(msgEv('rt-c1', ADM, 'รออนุมัติ')); ok('admin command: pending list', /ไม่มีรายการรออนุมัติ/.test(replyOf('rt-c1')[0]?.text || '') || replyOf('rt-c1')[0]?.type === 'flex');
      await hook(msgEv('rt-c2', ADM, 'ปิดบอท')); ok('admin command: bot off', (await api('GET', '/api/platform/admin/bot', null, at)).d.enabled === false);
      await hook(msgEv('rt-c3', ADM, 'เปิดบอท')); ok('admin command: bot on', (await api('GET', '/api/platform/admin/bot', null, at)).d.enabled === true);
      await hook(msgEv('rt-c4', 'Uother', 'ปิดบอท')); ok('non-admin cannot switch the bot off', (await api('GET', '/api/platform/admin/bot', null, at)).d.enabled === true);
      // ไม่มีคีย์ AI: ตอบจากคำตอบที่สอน, ที่เหลือส่งเข้า LINE แอดมิน
      const f1 = await api('POST', '/api/platform/admin/bot/faq', { question: 'มีแอปมือถือไหม', answer: 'ใช้ผ่านเบราว์เซอร์บนมือถือได้เลยครับ' }, at); ok('admin adds a taught answer', f1.status === 200 && f1.d.faq.length === 1);
      ok('empty taught answer rejected', (await api('POST', '/api/platform/admin/bot/faq', { question: 'x', answer: '' }, at)).status === 400);
      ok('site: chat shows once something is taught', (await api('GET', '/api/platform/site')).d.bot.enabled === true);
      const c1 = await api('POST', '/api/platform/chat', { sid: 'web1', messages: [{ role: 'user', content: 'มีแอปมือถือไหม?' }] }); ok('web chat (no AI key): answers from taught answer', c1.status === 200 && /เบราว์เซอร์บนมือถือ/.test(c1.d.text));
      const c2 = await api('POST', '/api/platform/chat', { sid: 'web1', messages: [{ role: 'user', content: 'รองรับเครื่องพิมพ์รุ่นไหนบ้าง' }] }); await sleep(200); const ov2 = (await api('GET', '/api/platform/admin/bot', null, at)).d;
      ok('web chat (no AI key): unknown question logged + sent to admin LINE', c2.d.unknown === true && ov2.unanswered.length === 1 && ov2.unanswered[0].channel === 'web' && pushesTo(ADM).some(m => m.type === 'text' && /ตอบไม่ได้ #/.test(m.text) && /เครื่องพิมพ์/.test(m.text)));
      ok('web chat: empty message → 400', (await api('POST', '/api/platform/chat', { sid: 'web1', messages: [] })).status === 400);
      await hook(msgEv('rt-f1', 'Ucust1', 'มีแอปมือถือไหม')); ok('LINE (no AI key): taught answer is used', /เบราว์เซอร์บนมือถือ/.test(replyOf('rt-f1')[0]?.text || ''));
      const uid1 = ov2.unanswered[0].id; await hook(msgEv('rt-t1', ADM, `สอน ${uid1} รองรับเครื่องพิมพ์ใบเสร็จ 80 มม. ทั่วไปครับ`)); const ov3 = (await api('GET', '/api/platform/admin/bot', null, at)).d;
      ok('admin teaches from LINE → remembered, question cleared', /จำคำตอบของ #/.test(replyOf('rt-t1')[0]?.text || '') && ov3.faq.length === 2 && ov3.unanswered.length === 0);
      ok('taught answer is used next time', /80 มม/.test((await api('POST', '/api/platform/chat', { sid: 'web2', messages: [{ role: 'user', content: 'รองรับเครื่องพิมพ์รุ่นไหนบ้าง' }] })).d.text));
      ok('edit + delete taught answer', (await api('PUT', '/api/platform/admin/bot/faq/' + ov3.faq[0].id, { question: ov3.faq[0].question, answer: 'แก้แล้วครับ' }, at)).d.faq[0].answer === 'แก้แล้วครับ' && (await api('DELETE', '/api/platform/admin/bot/faq/' + ov3.faq[0].id, null, at)).d.faq.length === 1);
      // มีคีย์ AI (Claude จำลอง): ตอบด้วย AI, [[UNKNOWN]] → แอดมินสอน → ส่งกลับลูกค้า
      await new Promise(r => aiStub.listen(AI_PORT, '127.0.0.1', r)); await stop(); await start({ ANTHROPIC_API_KEY: 'smoke-ai-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${AI_PORT}` });
      const at2 = (await api('POST', '/api/platform/admin/login', { user: 'admin', password: 'admin711' })).d.token;
      const ov4 = (await api('GET', '/api/platform/admin/bot', null, at2)).d; ok('after restart: AI ready, admin LINE link kept', ov4.ai_ready === true && ov4.admins.length === 1 && ov4.faq.length === 1);
      const w1 = await api('POST', '/api/platform/chat', { sid: 'web3', messages: [{ role: 'user', content: 'ราคาเท่าไหร่' }] }); const q1 = aiOut[aiOut.length - 1];
      ok('web chat: AI answer returned without markdown', w1.status === 200 && w1.d.text === 'ราคา 18,000 บาทต่อปี ไม่รวม VAT ครับ' && w1.d.unknown === false, JSON.stringify(w1.d));
      const sys = q1.body.system.map(x => x.text).join('\n'); ok('AI request: key, persona, live price, guide and taught answers in the prompt', q1.key === 'smoke-ai-key' && /น้องส้ม/.test(sys) && /18,000 บาท\/ปี/.test(sys) && /ขายหน้าร้าน \(POS\)/.test(sys) && /มีแอปมือถือไหม/.test(sys) && q1.body.system[0].cache_control?.type === 'ephemeral');
      ok('AI request: provider-only guide sections are left out', !/ADMIN_RESET/.test(sys));
      ok('AI request: detailed per-menu guide is in the prompt', /คู่มือการใช้งานรายเมนู/.test(sys) && /สร้างรอบเงินเดือน/.test(sys) && /โอนย้ายสาขา/.test(sys) && /ทำใบสำคัญจ่าย/.test(sys) && sys.length < 160000, String(sys.length));
      await hook(msgEv('rt-g1', 'Ucust2', 'ราคาเท่าไหร่ครับ')); ok('LINE: AI answers a general question', replyOf('rt-g1')[0]?.text === 'ราคา 18,000 บาทต่อปี ไม่รวม VAT ครับ');
      await hook(msgEv('rt-g2', 'Ucust2', 'ขอส่วนลดได้ไหม')); const q2 = aiOut[aiOut.length - 1]; const ov5 = (await api('GET', '/api/platform/admin/bot', null, at2)).d;
      ok('LINE: chat history is sent with the next question', q2.body.messages.length === 3 && q2.body.messages[1].role === 'assistant');
      ok('LINE: question the AI cannot answer → polite reply + logged + admin notified', /ส่งให้แอดมิน/.test(replyOf('rt-g2')[0]?.text || '') && !/UNKNOWN/.test(replyOf('rt-g2')[0].text) && ov5.unanswered.length === 1 && ov5.unanswered[0].channel === 'line' && pushesTo(ADM).some(m => m.type === 'text' && /ส่วนลด/.test(m.text)));
      const th = await api('POST', `/api/platform/admin/bot/unanswered/${ov5.unanswered[0].id}/teach`, { answer: 'ช่วงนี้ยังไม่มีส่วนลดครับ' }, at2);
      ok('admin teaches in console → answer pushed back to that LINE customer', th.status === 200 && th.d.pushed === true && th.d.unanswered.length === 0 && pushesTo('Ucust2').some(m => /ยังไม่มีส่วนลด/.test(m.text)));
      await hook(msgEv('rt-g3', 'Ucust2', 'AC-ZZZZZZ')); ok('unknown link code still gets the help reply (not sent to AI)', /ไม่พบรหัส/.test(replyOf('rt-g3')[0]?.text || ''));
      const used = (await api('GET', '/api/platform/admin/bot', null, at2)).d.used_today; await api('PUT', '/api/platform/admin/bot', { daily_limit: used }, at2); const n0 = aiOut.length;
      ok('daily limit stops AI calls', /ตอบไม่ได้ชั่วคราว/.test((await api('POST', '/api/platform/chat', { sid: 'web4', messages: [{ role: 'user', content: 'ราคา' }] })).d.text) && aiOut.length === n0);
      await api('PUT', '/api/platform/admin/bot', { daily_limit: 500, enabled: false }, at2);
      ok('bot switched off: site hides chat, chat endpoint 503', (await api('GET', '/api/platform/site')).d.bot.enabled === false && (await api('POST', '/api/platform/chat', { sid: 'web4', messages: [{ role: 'user', content: 'ราคา' }] })).status === 503);
      await hook(msgEv('rt-g4', 'Ucust3', 'สวัสดี')); ok('bot switched off: LINE falls back to the help reply', /ไม่พบรหัส/.test(replyOf('rt-g4')[0]?.text || '') && aiOut.length === n0);
      await api('PUT', '/api/platform/admin/bot', { enabled: true }, at2);
      ok('unlink admin LINE', (await api('DELETE', '/api/platform/admin/bot/admins/' + ADM, null, at2)).d.admins.length === 0);
      await hook(pbEv('rt-z1', ADM, 'act=ta!&id=' + tid)); ok('unlinked LINE can no longer use approval buttons', /เฉพาะบัญชี LINE ที่ผูกเป็นแอดมิน/.test(replyOf('rt-z1')[0]?.text || '')); }
    ok('SPA fallback serves index', (await fetch(S + '/some/deep/link')).status === 200);
    ok('unknown api → 404 json', (await api('GET', '/api/nothing')).status === 404);
    console.log(`\n✅ ผ่านทั้งหมด ${passed} ข้อ`);
  } catch (e) { console.error('\n❌ FAILED after', passed, 'checks:', e.message); process.exitCode = 1; }
  finally { await stop(); lineStub.close(); aiStub.close(); fs.rmSync(DATA_DIR, { recursive: true, force: true }); }
})();
