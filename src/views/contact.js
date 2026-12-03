import gsap from 'gsap';
import { esc, menuName } from '../util.js';

const BUDGETS = ['ไม่เกิน 50,000', '50,000 – 150,000', '150,000 – 500,000', 'มากกว่า 500,000', 'ยังไม่แน่ใจ'];

const formHTML = (ctx, attr = '') => `<form class="contact__form" ${attr} novalidate>
  <div class="form__row">
    <label><span>ชื่อ / Name *</span><input name="name" required maxlength="120" autocomplete="name"></label>
    <label><span>อีเมล / Email *</span><input name="email" type="email" required maxlength="200" autocomplete="email"></label>
  </div>
  <div class="form__row">
    <label><span>บริษัท / แบรนด์</span><input name="company" maxlength="160" autocomplete="organization"></label>
    <label><span>เบอร์โทร / Phone</span><input name="phone" type="tel" maxlength="40" autocomplete="tel"></label>
  </div>
  <div class="form__row">
    <label><span>ประเภทงาน / Type</span><select name="type">
      <option value="">— เลือก —</option>
      ${[menuName(ctx, '/event', 'Mechanical SFX'), 'Props / Art Department', 'Event', 'MV / Commercial', 'อื่นๆ / Other'].map((t) => `<option>${esc(t)}</option>`).join('')}
    </select></label>
    <label><span>งบประมาณ (บาท) / Budget</span><select name="budget">
      <option value="">— เลือก —</option>
      ${BUDGETS.map((b) => `<option>${esc(b)}</option>`).join('')}
    </select></label>
  </div>
  <label><span>วันที่ใช้งาน / Shoot date</span><input name="date" type="date"></label>
  <label><span>รายละเอียดงาน / Project *</span><textarea name="message" rows="5" required maxlength="5000"></textarea></label>
  <label class="form__hp" aria-hidden="true"><span>Website</span><input name="website" tabindex="-1" autocomplete="off"></label>
  <button type="submit" class="btn">ส่งข้อความ <span class="arrow">→</span></button>
  <p class="form__status" role="status"></p>
</form>`;
import { isPhone, panelsHTML, mountPanels } from '../phone.js';

export const contact = {
  mode: 'contact',
  title: () => 'Contact',
  render(ctx) {
    const s = ctx.settings;
    if (isPhone()) return panelsHTML({ view: 'contact', kicker: '06 — Contact', panels: [
      { cls: 'ph-contact', html: `<h1 class="contact__big"><span class="w"><span>Let's make</span></span> <span class="w"><span><em>something move.</em></span></span></h1>
        <div class="contact__info">
          <a class="contact__mail" href="mailto:${esc(s.email)}">${esc(s.email)}</a>
          ${s.phone ? `<p><a href="tel:${esc(s.phone.replace(/\s/g, ''))}">${esc(s.phone)}</a></p>` : ''}
          ${s.address ? `<p>${esc(s.address)}</p>` : ''}
          <ul class="contact__socials">${(s.socials || []).map((x) => `<li><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.label)} ↗</a></li>`).join('')}</ul>
        </div>
        <p class="ph__swipe">ปัดซ้ายเพื่อส่งข้อความ →</p>` },
      { cls: 'ph-contact ph-contact--form', html: formHTML(ctx) },
    ] });
    return `<section class="page contact contact--fit contact--intro">
      <div class="contact__grid">
        <div class="contact__side">
          <p class="page__kicker">06 — Contact</p>
          <h1 class="contact__big"><span class="w"><span>Let's make</span></span> <span class="w"><span><em>something</em></span></span> <span class="w"><span><em>move.</em></span></span></h1>
          <div class="contact__info">
            <a class="contact__mail" href="mailto:${esc(s.email)}">${esc(s.email)}</a>
            ${s.phone ? `<p><a href="tel:${esc(s.phone.replace(/\s/g, ''))}">${esc(s.phone)}</a></p>` : ''}
            ${s.address ? `<p>${esc(s.address)}</p>` : ''}
            <ul class="contact__socials">${(s.socials || []).map((x) => `<li><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.label)} ↗</a></li>`).join('')}</ul>
          </div>
        </div>
        ${formHTML(ctx)}
      </div>
    </section>`;
  },
  mount(el) {
    const off = el.querySelector('[data-ph]') ? mountPanels(el) : null;
    gsap.from(el.querySelectorAll('.contact__big .w > span'), { yPercent: 110, duration: 1.3, stagger: 0.1, ease: 'expo.out', delay: 0.15 });
    const form = el.querySelector('form');
    const page = el.querySelector('.contact--intro');
    let introTimer = 0;
    const settle = () => {
      if (!page?.classList.contains('contact--intro')) return;
      clearTimeout(introTimer);
      ['wheel', 'keydown', 'pointerdown', 'touchstart'].forEach((t) => window.removeEventListener(t, settle));
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) { page.classList.remove('contact--intro'); return; }
      // big heading shrinks into the left column, MOVE. drops to its own line, then the form rises in
      const parts = page.querySelectorAll('.page__kicker, .contact__big .w, .contact__info');
      const before = [...parts].map((n) => n.getBoundingClientRect());
      page.classList.remove('contact--intro');
      parts.forEach((n, i) => {
        const a = before[i], b = n.getBoundingClientRect();
        const k = a.height / Math.max(1, b.height); // one scale for both axes, so letters never stretch
        gsap.fromTo(n, { x: a.left - b.left, y: a.top - b.top, scale: k, transformOrigin: '0 0' },
          { x: 0, y: 0, scale: 1, duration: 1.25, ease: 'expo.inOut', delay: i * 0.03, clearProps: 'transform' });
      });
      gsap.fromTo(form, { autoAlpha: 0, y: 90 }, { autoAlpha: 1, y: 0, duration: 1.2, ease: 'expo.out', delay: 0.55, clearProps: 'transform,opacity,visibility' });
    };
    if (page) {
      introTimer = setTimeout(settle, 1900);
      ['wheel', 'keydown', 'pointerdown', 'touchstart'].forEach((t) => window.addEventListener(t, settle, { passive: true }));
    }
    const status = form.querySelector('.form__status');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      if (import.meta.env.VITE_STATIC === '1') { status.textContent = 'นี่คือเวอร์ชันสาธิต ฟอร์มยังไม่ได้ส่งข้อความจริง (ใช้ได้เมื่อรันพร้อมเซิร์ฟเวอร์)'; return; }
      if (!String(data.name || '').trim() || !/^\S+@\S+\.\S+$/.test(data.email || '') || !String(data.message || '').trim()) { status.textContent = 'กรุณากรอกชื่อ อีเมล และรายละเอียดงานให้ครบ'; return; }
      const btn = form.querySelector('button'); btn.disabled = true;
      status.textContent = 'กำลังส่ง…';
      const res = await fetch('/api/contact', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }).catch(() => null);
      btn.disabled = false;
      if (res?.ok) { form.reset(); status.textContent = 'ส่งแล้ว ขอบคุณครับ เราจะติดต่อกลับเร็วๆ นี้'; }
      else if (res?.status === 429) status.textContent = 'ส่งถี่เกินไป ลองใหม่อีกครั้งในอีกสักครู่';
      else status.textContent = 'ส่งไม่สำเร็จ ลองใหม่อีกครั้ง หรืออีเมลหาเราโดยตรงได้เลย';
    });
    return () => { clearTimeout(introTimer); ['wheel', 'keydown', 'pointerdown', 'touchstart'].forEach((t) => window.removeEventListener(t, settle)); off?.(); };
  },
};
