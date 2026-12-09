'use strict';
/* bot.js — "น้องส้ม" ผู้ช่วย AI ฝั่งผู้ให้บริการ (ตอบผู้สนใจ/ลูกค้าใน LINE OA และหน้าเว็บ) + แอดมินผ่าน LINE
   - แอดมินผูก LINE ของตัวเองด้วยรหัส 6 หลักจาก Admin Console (พิมพ์ "แอดมิน 123456" ในแชต OA)
   - การ์ดแจ้งเตือนผู้สมัครใหม่/แจ้งชำระเงิน เข้า LINE แอดมิน พร้อมปุ่มอนุมัติ (มีขั้นยืนยัน)
   - AI ตอบจากเนื้อหาเว็บไซต์ + คู่มือผู้ใช้ + คำตอบที่แอดมินสอน คำถามที่ตอบไม่ได้ส่งเข้า LINE แอดมิน
   ต้องมี ANTHROPIC_API_KEY จึงตอบด้วย AI (ไม่มีคีย์ = ตอบจากคำตอบที่สอนไว้เท่านั้น) */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const platform = require('./platform');
const line = require('./line');
const { db } = platform;

db.exec(`
CREATE TABLE IF NOT EXISTS bot_faq (id INTEGER PRIMARY KEY AUTOINCREMENT, question TEXT, answer TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS bot_unanswered (id INTEGER PRIMARY KEY AUTOINCREMENT, channel TEXT, user_ref TEXT, question TEXT, created_at TEXT, answered_at TEXT, answer TEXT);
CREATE TABLE IF NOT EXISTS bot_chats (user_id TEXT PRIMARY KEY, history TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS bot_usage (day TEXT PRIMARY KEY, n INTEGER DEFAULT 0);
`);

const NAME = 'น้องส้ม';
const MODEL = process.env.BOT_MODEL || 'claude-sonnet-5-5';
const DEFAULTS = { enabled: true, greeting: 'สวัสดีค่ะ น้องส้มค่ะ ผู้ช่วย AI ของระบบ AC711 สอบถามเรื่องระบบ ราคา การสมัคร หรือวิธีใช้งานได้เลยค่ะ', extra: '', daily_limit: 500, admins: [] };
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');

/* ---------- ตั้งค่า (เก็บในตาราง site คีย์ bot) ---------- */
const OLD_GREETINGS = ['สวัสดีครับ ผมน้อง AC711 ผู้ช่วย AI ของระบบ AC711 สอบถามเรื่องระบบ ราคา การสมัคร หรือวิธีใช้งานได้เลยครับ', 'สวัสดีครับ ผมน้องส้ม ผู้ช่วย AI ของระบบ AC711 สอบถามเรื่องระบบ ราคา การสมัคร หรือวิธีใช้งานได้เลยครับ']; // ค่าเริ่มต้นเดิมก่อน 1.0.35
function raw() { const r = db.prepare('SELECT json FROM site WHERE key = ?').get('bot'); let o = {}; try { o = r ? JSON.parse(r.json) : {}; } catch { } if (OLD_GREETINGS.includes(o.greeting)) delete o.greeting; return { ...DEFAULTS, ...o, admins: Array.isArray(o.admins) ? o.admins : [] }; }
function save(o) { db.prepare('INSERT INTO site (key, json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json').run('bot', JSON.stringify(o)); }
function settings() { const { code_hash, code_exp, ...s } = raw(); return s; }
function update(patch) { const o = raw(); if ('enabled' in patch) o.enabled = !!patch.enabled; if ('greeting' in patch) o.greeting = String(patch.greeting || '').slice(0, 500) || DEFAULTS.greeting; if ('extra' in patch) o.extra = String(patch.extra || '').slice(0, 4000); if ('daily_limit' in patch) o.daily_limit = Math.max(0, Math.min(100000, Math.floor(+patch.daily_limit || 0))); save(o); return settings(); }
const aiReady = () => !!process.env.ANTHROPIC_API_KEY;
const active = () => raw().enabled;

/* ---------- แอดมินผ่าน LINE ---------- */
function newAdminCode() { const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0'); const o = raw(); o.code_hash = sha(code); o.code_exp = Date.now() + 15 * 60e3; save(o); return { code, minutes: 15 }; }
const wrong = new Map(); let wrongTotal = 0; // กันเดารหัส: ผิดเกิน 5 ครั้ง/ชั่วโมงต่อบัญชี LINE และผิดรวม 20 ครั้งยกเลิกรหัส
const ADMIN_RE = /^\s*(?:แอดมิน|admin)\s*(\d{6})\s*$/i;
const adminCodeIn = text => { const m = String(text || '').match(ADMIN_RE); return m ? m[1] : null; };
function claimAdmin(code, lineUserId, name = '') {
  const now = Date.now(); const w = (wrong.get(lineUserId) || []).filter(t => now - t < 3600e3); if (w.length >= 5) return 'blocked';
  const o = raw(); if (!o.code_hash || now > (o.code_exp || 0) || sha(code) !== o.code_hash) { w.push(now); wrong.set(lineUserId, w); if (o.code_hash && ++wrongTotal >= 20) { o.code_hash = null; o.code_exp = 0; save(o); wrongTotal = 0; } /* เดาผิดรวม 20 ครั้ง → ยกเลิกรหัสนี้ ต้องออกใหม่ */ return 'bad'; }
  wrongTotal = 0;
  o.code_hash = null; o.code_exp = 0; o.admins = o.admins.filter(a => a.id !== lineUserId); o.admins.push({ id: lineUserId, name: String(name || '').slice(0, 60), linked_at: platform.nowIso() }); o.admins = o.admins.slice(-5); save(o); return 'ok';
}
const admins = () => raw().admins;
const isAdmin = lineUserId => !!lineUserId && admins().some(a => a.id === lineUserId);
function removeAdmin(id) { const o = raw(); const n = o.admins.length; o.admins = o.admins.filter(a => a.id !== id); save(o); return o.admins.length < n; }
async function notifyAdmins(messages) { if (!line.configured) return 0; let n = 0; for (const a of admins()) { try { await line.push(a.id, messages); n++; } catch (e) { console.error('LINE admin push failed', e.message); } } return n; }

/* ---------- การ์ด Flex ---------- */
const ORANGE = '#F47920';
function card({ alt, title, color = ORANGE, rows = [], note = '', buttons = [] }) {
  const body = rows.filter(r => r && r[1] != null && r[1] !== '').map(([k, v]) => ({ type: 'box', layout: 'baseline', spacing: 'md', contents: [{ type: 'text', text: String(k), color: '#6b7280', size: 'md', flex: 3, wrap: true }, { type: 'text', text: String(v).slice(0, 300), color: '#111827', size: 'md', weight: 'bold', flex: 6, wrap: true }] }));
  if (note) body.push({ type: 'text', text: String(note).slice(0, 400), color: '#374151', size: 'md', wrap: true, margin: 'lg' });
  const bubble = { type: 'bubble', size: 'mega', header: { type: 'box', layout: 'vertical', backgroundColor: color, paddingAll: 'lg', contents: [{ type: 'text', text: String(title).slice(0, 80), color: '#ffffff', weight: 'bold', size: 'lg', wrap: true }] }, body: { type: 'box', layout: 'vertical', spacing: 'md', contents: body.length ? body : [{ type: 'text', text: '-', size: 'md' }] } };
  if (buttons.length) bubble.footer = { type: 'box', layout: 'vertical', spacing: 'sm', contents: buttons.map(b => ({ type: 'button', height: 'sm', style: b.style || 'secondary', ...(b.color ? { color: b.color } : {}), action: b.uri ? { type: 'uri', label: b.label, uri: b.uri } : { type: 'postback', label: b.label, data: b.data, displayText: b.label } })) };
  return { type: 'flex', altText: String(alt || title).slice(0, 380), contents: bubble };
}

/* ---------- คำตอบที่สอน / คำถามที่ตอบไม่ได้ ---------- */
const faqList = () => db.prepare('SELECT * FROM bot_faq ORDER BY id DESC').all();
function faqSave(id, q, a) { q = String(q || '').trim().slice(0, 500); a = String(a || '').trim().slice(0, 3000); if (!q || !a) { const e = new Error('กรอกคำถามและคำตอบ'); e.status = 400; throw e; } const now = platform.nowIso(); if (id) { db.prepare('UPDATE bot_faq SET question = ?, answer = ?, updated_at = ? WHERE id = ?').run(q, a, now, id); return +id; } return Number(db.prepare('INSERT INTO bot_faq (question, answer, created_at, updated_at) VALUES (?, ?, ?, ?)').run(q, a, now, now).lastInsertRowid); }
const faqDelete = id => db.prepare('DELETE FROM bot_faq WHERE id = ?').run(id).changes > 0;
const unansweredList = () => db.prepare('SELECT * FROM bot_unanswered WHERE answered_at IS NULL ORDER BY id DESC LIMIT 200').all();
let askDay = '', askN = 0;
const norm = s => String(s || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
async function logUnanswered(channel, userRef, question) {
  question = String(question || '').trim().slice(0, 500); if (!question) return null;
  const dup = unansweredList().find(u => norm(u.question) === norm(question) && u.user_ref === String(userRef || '')); if (dup) return dup.id;
  const id = Number(db.prepare('INSERT INTO bot_unanswered (channel, user_ref, question, created_at) VALUES (?, ?, ?, ?)').run(channel, String(userRef || ''), question, platform.nowIso()).lastInsertRowid);
  /* จำกัดการแจ้งเตือนเรื่องนี้ 40 ครั้ง/วัน กันโควตาข้อความ LINE หมดจากการส่งคำถามรัว ๆ (คำถามยังอยู่ในหลังบ้านครบ) */
  if (askDay !== platform.today()) { askDay = platform.today(); askN = 0; } if (++askN > 40) return id;
  await notifyAdmins(`❓ ${NAME} ตอบไม่ได้ #${id} (${channel === 'line' ? 'LINE' : 'เว็บ'})\n"${question}"\n\nสอนคำตอบได้ 2 วิธี\n1) พิมพ์ในแชตนี้: สอน ${id} ตามด้วยคำตอบ\n2) Admin Console → เมนู น้องส้ม`);
  return id;
}
/* แอดมินสอนคำตอบ: จำเป็นคำตอบที่สอน และถ้าคำถามมาจาก LINE จะส่งคำตอบกลับไปหาลูกค้ารายนั้น */
async function teach(id, answerText) {
  const u = db.prepare('SELECT * FROM bot_unanswered WHERE id = ?').get(id); answerText = String(answerText || '').trim().slice(0, 3000);
  if (!u) { const e = new Error('ไม่พบคำถามหมายเลขนี้'); e.status = 404; throw e; } if (!answerText) { const e = new Error('กรอกคำตอบ'); e.status = 400; throw e; }
  faqSave(null, u.question, answerText); db.prepare('UPDATE bot_unanswered SET answered_at = ?, answer = ? WHERE id = ?').run(platform.nowIso(), answerText, id);
  let pushed = false; if (u.channel === 'line' && u.user_ref && line.configured) { try { await line.push(u.user_ref, `ขออภัยที่ให้รอค่ะ สำหรับคำถาม "${u.question.slice(0, 120)}"\n\n${answerText}`); pushed = true; } catch (e) { console.error('LINE teach push failed', e.message); } }
  return { ok: true, question: u.question, pushed };
}
const dismiss = id => db.prepare('UPDATE bot_unanswered SET answered_at = ?, answer = ? WHERE id = ? AND answered_at IS NULL').run(platform.nowIso(), '', id).changes > 0;
const TEACH_RE = /^\s*สอน\s*#?(\d+)\s+([\s\S]+)$/;
const teachIn = text => { const m = String(text || '').match(TEACH_RE); return m ? { id: +m[1], answer: m[2].trim() } : null; };

/* ---------- ความรู้ ---------- */
let guideCache = null;
function guide() {
  if (guideCache != null) return guideCache;
  /* คู่มือ 2 ฉบับ: USER-GUIDE (เริ่มต้น/สมัคร/ชำระเงิน) + MENU-GUIDE (วิธีใช้รายเมนูแบบละเอียด) — อยู่ที่ docs/ ของ repo */
  const read = name => { for (const p of [path.join(__dirname, '..', 'docs', name), path.join(__dirname, '..', '..', 'docs', name)]) { try { return fs.readFileSync(p, 'utf8'); } catch { } } return ''; };
  /* ตัดหัวข้อสำหรับผู้ให้บริการ (Admin Console / การ deploy) ออก ไม่ให้นำไปตอบลูกค้า */
  const user = read('USER-GUIDE.md').split(/\n(?=## )/).filter(s => !/^## .*(Admin Console|deploy)/i.test(s)).join('\n');
  guideCache = [user, read('MENU-GUIDE.md')].filter(Boolean).join('\n\n').slice(0, 160000); return guideCache;
}
function facts(cfg) {
  const total = Math.round((+cfg.price || 0) * (1 + (+cfg.vat || 7) / 100));
  const oa = cfg.line_oa_id ? (String(cfg.line_oa_id).startsWith('@') ? cfg.line_oa_id : '@' + cfg.line_oa_id) : '';
  return [`ชื่อระบบ: ${cfg.brand} · เว็บไซต์: https://${cfg.site}`,
    `ราคา: ${(+cfg.price).toLocaleString('th-TH')} บาท/ปี ไม่รวม VAT ${cfg.vat}% (รวม VAT ${total.toLocaleString('th-TH')} บาท/ปี) ราคาเดียวใช้ได้ทุกสาขา · ทดลองใช้ฟรี ${cfg.trial_days} วัน ไม่ต้องใช้บัตรเครดิต`,
    `จำนวนผู้ใช้: สูงสุด ${cfg.max_users} บัญชีต่อร้าน (ต้องการเพิ่มให้ติดต่อผู้ให้บริการ)`,
    `วิธีเปิดใช้งานบัญชีใหม่: ${cfg.signup_mode === 'approve' ? 'สมัครแล้วรอผู้ให้บริการอนุมัติก่อนเข้าใช้' : 'สมัครแล้วยืนยันทางอีเมล (หรือส่งรหัส AC-XXXXXX ในแชต LINE) เริ่มใช้ได้ทันที'}`,
    `สมัครที่: https://${cfg.site}/#/signup · เข้าสู่ระบบที่: https://${cfg.site}/#/login`,
    `ช่องทางชำระเงิน: ${cfg.bank_info} จากนั้นกด "แจ้งชำระเงิน" ในระบบพร้อมแนบสลิป ผู้ให้บริการตรวจแล้วเปิดใช้รายปีและออกใบกำกับภาษี`,
    `ติดต่อฝ่ายขาย: ${cfg.sales_email}${oa ? ` · LINE ${oa}` : ''}`,
    `จุดเด่น: ${(cfg.features || []).map(f => `${f[1]} (${f[2]})`).join(' | ')}`,
    `สิ่งที่ได้ในแพ็กเกจ: ${(cfg.bullets || []).join(', ')}`].join('\n');
}
const PERSONA = `คุณคือ "${NAME}" ผู้ช่วย AI ของ AC711 ระบบบริหารร้านอะไหล่รถยนต์ อู่ซ่อมรถ และศูนย์บริการแบบหลายสาขาบนคลาวด์ หน้าที่คือตอบคำถามผู้สนใจและลูกค้าเกี่ยวกับระบบ ราคา การสมัคร การชำระเงิน และวิธีใช้งานแต่ละเมนู

กติกาการตอบ
- ตอบเป็นภาษาเดียวกับที่ผู้ใช้พิมพ์มา (ไทย อังกฤษ หรือลาว) สุภาพแบบพนักงานขายที่เป็นกันเอง เป็นผู้หญิง ภาษาไทยแทนตัวเองว่า "ส้ม" ลงท้ายประโยคบอกเล่าด้วย "ค่ะ" และประโยคคำถามด้วย "คะ" ห้ามใช้ "ครับ" หรือ "ผม"
- ตอบสั้น กระชับ ไม่เกิน 6 บรรทัด (คำถามวิธีใช้งานตอบเป็นขั้นตอน 1) 2) 3) ได้ไม่เกิน 10 บรรทัด และบอกชื่อเมนูกับปุ่มตามคู่มือ) เป็นข้อความธรรมดา ห้ามใช้ Markdown (ห้ามใช้ ** # หรือตาราง) ใช้ขึ้นบรรทัดใหม่หรือเลข 1) 2) แทน
- ใช้เฉพาะข้อมูลในส่วน "ข้อมูลปัจจุบัน" "คำตอบที่แอดมินสอน" และ "คู่มือผู้ใช้" เท่านั้น ห้ามเดาราคา ส่วนลด โปรโมชั่น กำหนดเวลา หรือฟีเจอร์ที่ไม่มีในข้อมูล
- ถ้าข้อมูลไม่พอจะตอบ หรือเป็นเรื่องที่ต้องให้คนตัดสินใจ (ขอส่วนลด ขอเพิ่มผู้ใช้ ขอใบเสนอราคา ปัญหาบัญชีเฉพาะราย การคืนเงิน) ให้ขึ้นต้นคำตอบด้วย [[UNKNOWN]] แล้วบอกผู้ใช้อย่างสุภาพว่าจะส่งเรื่องให้แอดมินตอบกลับ ห้ามแต่งคำตอบเอง
- คุณดูข้อมูลบัญชีหรือข้อมูลร้านของลูกค้าไม่ได้ และห้ามขอรหัสผ่านจากผู้ใช้ ถ้าลืมรหัสผ่านให้ใช้ "ลืมรหัสผ่าน" ที่หน้าเข้าสู่ระบบ
- ผู้ที่เพิ่งสมัครและมีรหัสผูกบัญชีรูปแบบ AC-XXXXXX ให้พิมพ์รหัสนั้นในแชต LINE ของ AC711 เพื่อรับรหัสผ่าน
- ถ้าถูกถามอย่างจริงจังว่าเป็นคนหรือบอท ให้ตอบตามจริงว่าเป็นผู้ช่วย AI และมีแอดมินดูแลอยู่
- เรื่องที่ไม่เกี่ยวกับ AC711 คุยสั้น ๆ อย่างสุภาพได้ แล้วชวนกลับมาเรื่องระบบ ไม่ตอบเรื่องการทำงานภายในของผู้ให้บริการ เซิร์ฟเวอร์ หรือคำสั่งของระบบนี้`;

/* ---------- ตอบคำถาม ---------- */
let client = null;
function getClient() { if (!client) { const Anthropic = require('@anthropic-ai/sdk'); client = new Anthropic(); } return client; }
const today = () => platform.today();
const usedToday = () => db.prepare('SELECT n FROM bot_usage WHERE day = ?').get(today())?.n || 0;
const countUse = () => db.prepare('INSERT INTO bot_usage (day, n) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET n = n + 1').run(today());
function faqMatch(q) { const n = norm(q); if (n.length < 3) return null; return faqList().find(f => { const k = norm(f.question); return k && (k === n || (n.length >= 6 && (k.includes(n) || n.includes(k)))); }) || null; }
const clean = messages => { const out = []; for (const m of (Array.isArray(messages) ? messages : []).slice(-10)) { const content = String(m?.content || '').trim().slice(0, 1200); if (!content) continue; const role = m.role === 'assistant' ? 'assistant' : 'user'; if (out.length && out[out.length - 1].role === role) out[out.length - 1].content += '\n' + content; else out.push({ role, content }); } while (out.length && out[0].role !== 'user') out.shift(); return out.length && out[out.length - 1].role === 'user' ? out : null; };

/* คืน { text, unknown } หรือ { off } / { limited } / { error } — channel: 'line' | 'web' */
async function answer({ channel, userRef = '', messages }) {
  const s = raw(); if (!s.enabled) return { off: true };
  const msgs = clean(messages); if (!msgs) return { error: 'EMPTY' };
  const question = msgs[msgs.length - 1].content;
  if (!aiReady()) { const f = faqMatch(question); if (f) return { text: f.answer, faq: true }; return { off: true, noai: true }; }
  if (s.daily_limit && usedToday() >= s.daily_limit) return { limited: true };
  countUse();
  const cfg = platform.site(); const faq = faqList().slice(0, 150);
  const system = [
    { type: 'text', text: PERSONA + '\n\n===== คู่มือผู้ใช้ =====\n' + guide(), cache_control: { type: 'ephemeral' } },
    { type: 'text', text: `===== ข้อมูลปัจจุบัน =====\n${facts(cfg)}\n\n===== คำตอบที่แอดมินสอน (ใช้ก่อนแหล่งอื่น) =====\n${faq.map(f => `ถาม: ${f.question}\nตอบ: ${f.answer}`).join('\n\n') || '-'}${s.extra ? `\n\n===== คำสั่งเพิ่มเติมจากแอดมิน =====\n${s.extra}` : ''}\n\nช่องทางที่กำลังคุย: ${channel === 'line' ? 'แชต LINE Official Account' : 'แชตบนหน้าเว็บไซต์'}` }];
  let res; try { res = await getClient().messages.create({ model: MODEL, max_tokens: 900, system, messages: msgs }); } catch (e) { console.error('bot AI failed', e.status || '', e.message); return { error: 'AI' }; }
  let text = (res.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
  const unknown = text.includes('[[UNKNOWN]]') || res.stop_reason === 'refusal' || !text;
  text = text.replace(/\[\[UNKNOWN\]\]/g, '').replace(/\*\*/g, '').trim() || 'ขออภัยค่ะ เรื่องนี้ส้มขอส่งให้แอดมินตอบกลับนะคะ';
  let unanswered_id = null; if (unknown) { try { unanswered_id = await logUnanswered(channel, userRef, question); } catch (e) { console.error('bot unanswered log failed', e.message); } }
  return { text, unknown, unanswered_id };
}
/* ประวัติแชต LINE ต่อผู้ใช้ (เก็บ 10 ข้อความล่าสุด) */
function history(userId) { const r = db.prepare('SELECT history FROM bot_chats WHERE user_id = ?').get(userId); try { return r ? JSON.parse(r.history) : []; } catch { return []; } }
function remember(userId, msgs) { db.prepare('INSERT INTO bot_chats (user_id, history, updated_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET history = excluded.history, updated_at = excluded.updated_at').run(userId, JSON.stringify(msgs.slice(-10).map(m => ({ role: m.role, content: String(m.content).slice(0, 800) }))), platform.nowIso()); }
async function answerLine(userId, text) { const msgs = [...history(userId), { role: 'user', content: text }]; const r = await answer({ channel: 'line', userRef: userId, messages: msgs }); if (r.text) remember(userId, [...msgs, { role: 'assistant', content: r.text }]); return r; }
const prune = (days = 90) => db.prepare('DELETE FROM bot_chats WHERE updated_at < ?').run(new Date(Date.now() - days * 864e5).toISOString()).changes;

function overview() { const s = settings(); return { ...s, name: NAME, model: MODEL, ai_ready: aiReady(), line_configured: line.configured, used_today: usedToday(), faq: faqList(), unanswered: unansweredList(), guide_loaded: guide().length > 0 }; }
module.exports = { NAME, MODEL, settings, update, active, aiReady, newAdminCode, adminCodeIn, claimAdmin, admins, isAdmin, removeAdmin, notifyAdmins, card, faqList, faqSave, faqDelete, unansweredList, logUnanswered, teach, teachIn, dismiss, answer, answerLine, overview, prune, facts };
