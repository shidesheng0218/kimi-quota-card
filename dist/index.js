const SERVER = 'quota';
const PRICE = { input: 20, output: 100, cacheRead: 2, cacheCreation: 20 };
const CHARS_PER_TOKEN = 3;
const SVG_NS = 'http://www.w3.org/2000/svg';

function fmtTokens(n) {
  if (n >= 100000000) return (n / 100000000).toFixed(2) + ' 亿';
  if (n >= 10000) return (n / 10000).toFixed(1) + ' 万';
  return String(n);
}

function pct(r) {
  return Math.round(r * 100) + '%';
}

function toneFor(remaining, threshold) {
  if (remaining * 100 <= threshold / 2) return 'danger';
  if (remaining * 100 <= threshold) return 'warning';
  if (remaining >= 0.5) return 'success';
  return 'info';
}

function resetCountdown(iso) {
  if (!iso) return '';
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return '即将重置';
  const h = Math.floor(ms / 3600000);
  const d = Math.floor(h / 24);
  if (d >= 1) return `${d} 天后重置`;
  const m = Math.floor((ms % 3600000) / 60000);
  return h >= 1 ? `${h} 小时后重置` : `${m} 分钟后重置`;
}

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function bar(remaining, tone) {
  const track = el('div');
  track.style.cssText = 'flex:1;height:6px;border-radius:3px;background:var(--color-fill-2);overflow:hidden;';
  const fill = el('div');
  const color =
    tone === 'danger' ? 'var(--color-danger)' : tone === 'warning' ? 'var(--color-warning)' : 'var(--color-accent)';
  fill.style.cssText = `height:100%;width:${Math.max(2, remaining * 100)}%;background:${color};border-radius:3px;`;
  track.appendChild(fill);
  return track;
}

function groupRow(label, valueNode) {
  const row = el('div', 'kc-group-row');
  row.style.cssText = 'display:flex;align-items:center;gap:10px;';
  const lab = el('span', null, label);
  lab.style.cssText = 'color:var(--color-text-muted);font-size:12px;min-width:64px;';
  row.appendChild(lab);
  if (typeof valueNode === 'string') {
    const v = el('span', null, valueNode);
    v.style.cssText = 'font-size:12px;font-variant-numeric:tabular-nums;';
    row.appendChild(v);
  } else {
    valueNode.style.flex = '1';
    row.appendChild(valueNode);
  }
  return row;
}

function sparkline(history, key, tone) {
  const w = 220;
  const h = 36;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.style.cssText = 'width:100%;height:36px;display:block;';
  const pts = (history || []).filter((p) => typeof p[key] === 'number');
  const color =
    tone === 'danger' ? 'var(--color-danger)' : tone === 'warning' ? 'var(--color-warning)' : 'var(--color-accent)';
  if (pts.length === 0) {
    const t = document.createElementNS(SVG_NS, 'text');
    t.setAttribute('x', '4');
    t.setAttribute('y', '22');
    t.setAttribute('font-size', '11');
    t.setAttribute('fill', 'var(--color-text-faint)');
    t.textContent = '采样中…';
    svg.appendChild(t);
    return svg;
  }
  const n = pts.length;
  const coords = pts.map((p, i) => {
    const x = n === 1 ? w / 2 : (i / (n - 1)) * w;
    const remaining = Math.max(0, Math.min(1, 1 - p[key]));
    const y = Math.max(2, Math.min(h - 2, h - remaining * h));
    return [x, y];
  });
  if (coords.length >= 2) {
    const area = document.createElementNS(SVG_NS, 'polygon');
    const areaPts = `0,${h} ` + coords.map((c) => c.join(',')).join(' ') + ` ${w},${h}`;
    area.setAttribute('points', areaPts);
    area.setAttribute('fill', color);
    area.setAttribute('opacity', '0.12');
    svg.appendChild(area);
    const line = document.createElementNS(SVG_NS, 'polyline');
    line.setAttribute('points', coords.map((c) => c.join(',')).join(' '));
    line.setAttribute('fill', 'none');
    line.setAttribute('stroke', color);
    line.setAttribute('stroke-width', '1.5');
    line.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(line);
  }
  const last = coords[coords.length - 1];
  const dot = document.createElementNS(SVG_NS, 'circle');
  dot.setAttribute('cx', last[0]);
  dot.setAttribute('cy', last[1]);
  dot.setAttribute('r', '2.5');
  dot.setAttribute('fill', color);
  svg.appendChild(dot);
  return svg;
}

export async function activate(ctx) {
  const threshold = Number((await ctx.settings.get('warnThreshold')) ?? 15) || 15;
  const showCost = (await ctx.settings.get('showCost')) ?? true;
  let account = (await ctx.storage.get('account')) || null;

  ctx.subscriptions.push(
    ctx.ui.registerSessionCard({
      id: 'quota',
      async mount(elRoot, card) {
        let disposed = false;
        let liveTps = 0;
        let tpsNode = null;
        let sid = null;
        try {
          const cur = await ctx.session.getCurrent();
          sid = typeof cur === 'string' ? cur : cur && (cur.id || cur.sessionId);
        } catch {
          sid = null;
        }

        const render = async () => {
          if (disposed) return;
          let data;
          try {
            const res = await ctx.mcp.callTool(SERVER, 'get_quota', { sessionId: sid, account });
            data = JSON.parse(res.content[0].text);
          } catch (e) {
            card.setSummary('额度不可用', 'muted');
            elRoot.replaceChildren(el('div', 'kc-empty', '取数助手未就绪：' + (e.message || e)));
            return;
          }
          if (data.account) account = data.account;

          const windows = data.windows || [];
          const session = data.session || {};
          const tightest = windows.reduce((a, w) => (!a || w.remainingRatio < a.remainingRatio ? w : a), null);
          const tone = tightest ? toneFor(tightest.remainingRatio, threshold) : 'muted';
          const summary = tightest ? `${tightest.label} 剩 ${pct(tightest.remainingRatio)}` : '无额度数据';
          card.setSummary(summary, tone);

          const wrap = el('div');
          wrap.style.cssText = 'display:flex;flex-direction:column;gap:10px;';

          const accounts = data.accounts || [];
          if (accounts.length > 1) {
            const sel = el('select', 'kc-select');
            sel.style.cssText = 'width:100%;font-size:12px;';
            for (const a of accounts) {
              const opt = el('option', null, a.label);
              opt.value = a.id;
              if (a.id === account) opt.selected = true;
              sel.appendChild(opt);
            }
            sel.addEventListener('change', async () => {
              account = sel.value;
              await ctx.storage.set('account', account);
              await render();
            });
            wrap.appendChild(sel);
          }

          if (data.error) {
            const warn = el('div', null, data.error);
            warn.style.cssText = 'font-size:12px;color:var(--color-warning);';
            wrap.appendChild(warn);
          }

          if (windows.length) {
            const g = el('div', 'kc-group');
            for (const w of windows) {
              const wt = toneFor(w.remainingRatio, threshold);
              const line = el('div', 'kc-group-row');
              line.style.cssText = 'display:flex;align-items:center;gap:10px;';
              const lab = el('span', null, w.label);
              lab.style.cssText = 'font-size:12px;color:var(--color-text-muted);min-width:64px;';
              const right = el('span', null, pct(w.remainingRatio));
              right.style.cssText = 'font-size:12px;font-variant-numeric:tabular-nums;min-width:38px;text-align:right;';
              line.append(lab, bar(w.remainingRatio, wt), right);
              g.appendChild(line);
              const cd = resetCountdown(w.resetTime);
              if (cd) {
                const sub = el('div', null, cd);
                sub.style.cssText = 'font-size:11px;color:var(--color-text-faint);padding:0 0 4px 74px;';
                g.appendChild(sub);
              }
            }
            wrap.appendChild(g);
          }

          if (tightest) {
            const tg = el('div', 'kc-group');
            const trendRow = el('div', 'kc-group-row');
            trendRow.style.cssText = 'display:flex;flex-direction:column;gap:4px;';
            const head = el('div');
            head.style.cssText = 'display:flex;justify-content:space-between;font-size:11px;color:var(--color-text-faint);';
            head.append(el('span', null, `${tightest.label}趋势`), el('span', null, '剩余比例'));
            trendRow.append(head, sparkline(data.history, tightest.key, tone));
            tg.appendChild(trendRow);
            wrap.appendChild(tg);
          }

          const sg = el('div', 'kc-group');
          const tokVal = `入 ${fmtTokens(session.input || 0)} · 出 ${fmtTokens(session.output || 0)} · 缓存 ${fmtTokens(session.cacheRead || 0)}`;
          sg.appendChild(groupRow('本会话', tokVal));

          const tpsWrap = el('span');
          tpsWrap.style.cssText = 'font-size:12px;font-variant-numeric:tabular-nums;';
          tpsNode = el('span', null, liveTps > 0 ? `≈ ${Math.round(liveTps)} tok/s` : '空闲');
          tpsWrap.appendChild(tpsNode);
          sg.appendChild(groupRow('输出速度', tpsWrap));

          if (session.model) {
            const highspeed = /highspeed/i.test(session.model);
            const name = session.model.replace(/^kimi-code\//, '');
            const mv = el('span');
            mv.style.cssText = 'font-size:12px;display:flex;align-items:center;gap:6px;';
            mv.appendChild(el('span', null, name));
            if (highspeed) {
              const badge = el('span', null, '⚡2x');
              badge.style.cssText = 'font-size:11px;color:var(--color-warning);';
              mv.appendChild(badge);
            }
            sg.appendChild(groupRow('模型', mv));
          }

          if (showCost) {
            const cost =
              ((session.input || 0) * PRICE.input +
                (session.output || 0) * PRICE.output +
                (session.cacheRead || 0) * PRICE.cacheRead +
                (session.cacheCreation || 0) * PRICE.cacheCreation) /
              1000000;
            const cv = el('span', null, `≈ ¥${cost.toFixed(2)}`);
            cv.style.cssText = 'font-size:12px;font-variant-numeric:tabular-nums;';
            cv.title = '按官方公示价估算（输入20/缓存2/输出100 元/百万token），不同模型实际价格有差异。';
            sg.appendChild(groupRow('估算花费', cv));
          }
          wrap.appendChild(sg);

          if (tightest && tightest.remainingRatio * 100 <= threshold) {
            const alert = el('div');
            alert.style.cssText = 'display:flex;align-items:center;gap:8px;font-size:12px;color:var(--color-warning);';
            alert.appendChild(el('span', 'kc-status kc-status--' + tone));
            alert.appendChild(el('span', null, `${tightest.label}额度偏低，建议收尾或切回常速模型。`));
            wrap.appendChild(alert);
          }

          elRoot.replaceChildren(wrap);
        };

        await render();
        const timer = setInterval(render, 30000);

        let sub = null;
        if (sid) {
          let chars = 0;
          let t0 = 0;
          let ema = 0;
          sub = ctx.session.onEvent(sid, (ev) => {
            if (ev.type === 'turn.start') {
              chars = 0;
              t0 = Date.now();
              ema = 0;
            } else if (ev.type === 'message.delta') {
              const d = ev.delta || (ev.data && ev.data.delta) || '';
              chars += d.length;
              const elapsed = (Date.now() - t0) / 1000;
              if (elapsed > 0.3) {
                const inst = chars / elapsed / CHARS_PER_TOKEN;
                ema = ema === 0 ? inst : ema * 0.7 + inst * 0.3;
                liveTps = ema;
                if (tpsNode) tpsNode.textContent = `≈ ${Math.round(ema)} tok/s`;
              }
            } else if (ev.type === 'turn.end') {
              if (tpsNode && liveTps > 0) tpsNode.textContent = `≈ ${Math.round(liveTps)} tok/s（上一轮）`;
            }
          });
        }

        return () => {
          disposed = true;
          clearInterval(timer);
          if (sub && sub.dispose) sub.dispose();
          elRoot.replaceChildren();
        };
      },
    }),
  );
}
