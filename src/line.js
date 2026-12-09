'use strict';
/* line.js — LINE Official Account (Messaging API): ลูกค้าส่งรหัสจากหน้าสมัครมาในแชต → ระบบผูกบัญชี ส่งรหัสผ่าน และแจ้งเตือน (อนุมัติ/หมดอายุ/ชำระเงิน) ทาง LINE
   ตั้งค่า: LINE_CHANNEL_ACCESS_TOKEN + LINE_CHANNEL_SECRET (จาก LINE Developers → Messaging API) และตั้ง Webhook URL เป็น https://<โดเมน>/api/platform/line/webhook */
const crypto = require('crypto');
const TOKEN = process.env.LINE_CHANNEL_ACCESS_TOKEN || '';
const SECRET = process.env.LINE_CHANNEL_SECRET || '';
const API = process.env.LINE_API_BASE || 'https://api.line.me';
const configured = !!(TOKEN && SECRET);

function verifySignature(sig, raw) { if (!SECRET || !sig || !raw) return false; const h = crypto.createHmac('sha256', SECRET).update(raw).digest('base64'); return h.length === sig.length && crypto.timingSafeEqual(Buffer.from(h), Buffer.from(sig)); }
async function req(method, p, body) { const r = await fetch(API + p, { method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + TOKEN }, body: body ? JSON.stringify(body) : undefined }); const txt = await r.text().catch(() => ''); let j = {}; try { j = txt ? JSON.parse(txt) : {}; } catch { j = { raw: txt.slice(0, 200) }; } if (!r.ok) { const e = new Error(`LINE ${method} ${p} → ${r.status} ${j.message || txt.slice(0, 200)}`); e.status = r.status; throw e; } return j; }
async function call(p, body) { if (!TOKEN) return { sent: false }; await req('POST', p, body); return { sent: true }; }
/* Management API: ข้อมูลบอท / Webhook (ให้เซิร์ฟเวอร์ลงทะเบียน Webhook URL เองและทดสอบได้จาก Admin Console) */
const botInfo = () => req('GET', '/v2/bot/info');
const getWebhook = () => req('GET', '/v2/bot/channel/webhook/endpoint').catch(e => (e.status === 404 ? { endpoint: '', active: false } : Promise.reject(e)));
const setWebhook = endpoint => req('PUT', '/v2/bot/channel/webhook/endpoint', { endpoint });
const testWebhook = endpoint => req('POST', '/v2/bot/channel/webhook/test', { endpoint });
/* ตั้ง Webhook URL ให้ตรงกับเซิร์ฟเวอร์นี้ (เรียกตอนสตาร์ทและจากปุ่มใน Admin Console) */
async function ensureWebhook(endpoint) { if (!configured) return { configured: false }; const cur = await getWebhook(); let changed = false; if (cur.endpoint !== endpoint) { await setWebhook(endpoint); changed = true; } const after = changed ? await getWebhook() : cur; let test = null; try { test = await testWebhook(endpoint); } catch (e) { test = { success: false, reason: e.message }; } return { configured: true, endpoint: after.endpoint || endpoint, active: !!after.active, changed, test }; }
async function status(endpoint) { if (!configured) return { configured: false }; const out = { configured: true, expected: endpoint }; try { const b = await botInfo(); out.bot = { name: b.displayName, basic_id: b.basicId, picture: b.pictureUrl || '', premium_id: b.premiumId || '' }; } catch (e) { out.error = e.message; return out; } try { const w = await getWebhook(); out.webhook = { endpoint: w.endpoint || '', active: !!w.active }; } catch (e) { out.webhook = { endpoint: '', active: false, error: e.message }; } return out; }
const texts = m => [].concat(m).filter(Boolean).slice(0, 5).map(t => (t && typeof t === 'object' ? t : { type: 'text', text: String(t).slice(0, 4900) })); // ข้อความธรรมดา หรือ object ข้อความ LINE (เช่น Flex)
const profile = userId => req('GET', '/v2/bot/profile/' + encodeURIComponent(userId)).catch(() => ({}));
const reply = (replyToken, m) => call('/v2/bot/message/reply', { replyToken, messages: texts(m) });
const push = (to, m) => to ? call('/v2/bot/message/push', { to, messages: texts(m) }) : Promise.resolve({ sent: false });
/* รหัสผูก LINE ที่แสดงบนหน้าจอหลังสมัคร เช่น AC-7K3M9P (ตัดตัวอักษรที่สับสน 0/O 1/I) */
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const genCode = () => 'AC-' + Array.from(crypto.randomBytes(6), b => CODE_CHARS[b % CODE_CHARS.length]).join('');
const findCode = text => { const m = String(text || '').toUpperCase().replace(/\s+/g, '').match(/AC-?([ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6})/); return m ? 'AC-' + m[1] : null; };

const msg = {
  welcome: cfg => `สวัสดีครับ นี่คือ LINE ของ ${cfg.brand}\nถ้าเพิ่งสมัครใช้บริการ ให้พิมพ์รหัสผูกบัญชีที่แสดงบนหน้าจอหลังสมัคร (รูปแบบ AC-XXXXXX) ส่งมาในแชตนี้ ระบบจะส่งรหัสผ่านและแจ้งผลการเปิดใช้งานให้ทางนี้ครับ`,
  unknown: cfg => `ไม่พบรหัสผูกบัญชี กรุณาพิมพ์รหัสรูปแบบ AC-XXXXXX ที่แสดงบนหน้าจอหลังสมัคร หรือติดต่อ ${cfg.sales_email}`,
  linked: (cfg, d) => `ผูกบัญชี LINE กับ ${cfg.brand} เรียบร้อยครับ\n\nร้าน: ${d.company}\nรหัสร้าน: ${d.code}\nชื่อผู้ใช้: ${d.email}\nรหัสผ่านใหม่: ${d.password}\n\n${d.pending ? 'บัญชีอยู่ระหว่างรอผู้ให้บริการตรวจสอบและอนุมัติ เมื่อเปิดใช้งานแล้วจะแจ้งทาง LINE นี้ทันทีครับ' : `เข้าใช้งานได้ที่ ${d.url} (แนะนำให้เปลี่ยนรหัสผ่านหลังเข้าสู่ระบบครั้งแรก)`}`,
  approved: (cfg, d) => `✅ ${cfg.brand} เปิดใช้งานบัญชีของ ${d.company} แล้วครับ\nทดลองใช้ฟรีถึงวันที่ ${d.until}\nเข้าสู่ระบบ: ${d.url}\nชื่อผู้ใช้: ${d.email}${d.password ? `\nรหัสผ่าน: ${d.password}` : ' (รหัสผ่านตามที่ได้รับตอนสมัคร)'}`,
  annual: (cfg, d) => `✅ ${cfg.brand}: เปิดใช้งานแพ็กเกจรายปีของ ${d.company} แล้ว ใช้งานได้ถึง ${d.until}${d.invoice_no ? `\nใบกำกับภาษีเลขที่ ${d.invoice_no} ดาวน์โหลดได้ในหน้าแพ็กเกจ` : ''}\nเข้าสู่ระบบ: ${d.url}`,
  rejected: (cfg, d) => `❌ ${cfg.brand}: การแจ้งชำระเงินของ ${d.company} ยอด ${d.amount} บาท ยังไม่ผ่านการตรวจสอบ${d.note ? `\nเหตุผล: ${d.note}` : ''}\nกรุณาตรวจสอบและแจ้งชำระเงินใหม่ หรือติดต่อ ${cfg.sales_email}`,
  reminder: (cfg, d) => `⏰ ${cfg.brand}: บัญชี ${d.company} (${d.label}) จะหมดอายุวันที่ ${d.expiry} (อีก ${d.days} วัน)\nชำระค่าบริการรายปี ${d.total} บาท (รวม VAT) แล้วแจ้งชำระเงินในระบบเพื่อใช้งานต่อเนื่อง\n${d.url}`,
  newpass: (cfg, d) => `🔑 ${cfg.brand}: ผู้ให้บริการรีเซ็ตรหัสผ่านของ ${d.company} แล้ว\nชื่อผู้ใช้: ${d.email}\nรหัสผ่านใหม่: ${d.password}\nเข้าสู่ระบบ: ${d.url}`,
};
module.exports = { configured, verifySignature, reply, push, profile, genCode, findCode, msg, botInfo, getWebhook, setWebhook, testWebhook, ensureWebhook, status };
