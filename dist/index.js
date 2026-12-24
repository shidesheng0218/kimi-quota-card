const SERVER = 'quota';
const PRICE = { input: 20, output: 100, cacheRead: 2, cacheCreation: 20 };
const CHARS_PER_TOKEN = 3;
const SVG_NS = 'http://www.w3.org/2000/svg';

const clamp = (v, fallback, min, max) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

function resolveLang(setting, locale) {
  if (setting === 'zh' || setting === 'en') return setting;
  return String(locale || '').toLowerCase().startsWith('zh') ? 'zh' : 'en';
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

function sparkline(history, key, tone, emptyText) {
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
    t.textContent = emptyText;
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
    area.setAttribute('points', `0,${h} ` + coords.map((c) => c.join(',')).join(' ') + ` ${w},${h}`);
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
  let threshold = 15;
  let showCost = true;
  let notifyEnabled = true;
  let language = 'auto';
  let guardMode = 'warn';
  let guardThreshold = 15;
  let reportDays = 7;
  let account = null;
  let lang = resolveLang(language, ctx.env && ctx.env.locale);

  const loadSettings = async () => {
    threshold = clamp(await ctx.settings.get('warnThreshold'), 15, 0, 100);
    showCost = (await ctx.settings.get('showCost')) ?? true;
    notifyEnabled = (await ctx.settings.get('notifyEnabled')) ?? true;
    language = (await ctx.settings.get('language')) || 'auto';
    guardMode = (await ctx.settings.get('guardMode')) || 'warn';
    guardThreshold = clamp(await ctx.settings.get('guardThreshold'), 15, 0, 100);
    reportDays = clamp(await ctx.settings.get('reportDays'), 7, 1, 90);
    lang = resolveLang(language, ctx.env && ctx.env.locale);
  };
  await loadSettings();
  account = (await ctx.storage.get('account')) || null;

  const tr = (zh, en) => (lang === 'en' ? en : zh);
  const fmtTokens = (n) => {
    if (lang === 'en') {
      if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
      if (n >= 1000) return (n / 1000).toFixed(1) + 'K';
      return String(n);
    }
    if (n >= 100000000) return (n / 100000000).toFixed(2) + ' 亿';
    if (n >= 10000) return (n / 10000).toFixed(1) + ' 万';
    return String(n);
  };
  const resetCountdown = (iso) => {
    if (!iso) return '';
    const ms = new Date(iso).getTime() - Date.now();
    if (ms <= 0) return tr('即将重置', 'Resetting soon');
    const h = Math.floor(ms / 3600000);
    const d = Math.floor(h / 24);
    if (d >= 1) return tr(`${d} 天后重置`, `Resets in ${d}d`);
    const m = Math.floor((ms % 3600000) / 60000);
    return h >= 1 ? tr(`${h} 小时后重置`, `Resets in ${h}h`) : tr(`${m} 分钟后重置`, `Resets in ${m}m`);
  };
  const errText = (e) => (e && typeof e === 'object' ? e[lang] || e.zh || e.en : String(e));

  const renders = new Set();
  const rerenderAll = () => {
    for (const r of renders) r();
  };

  const writeNotifyConfig = async () => {
    try {
      await ctx.fs.writeText(
        'notify-config.json',
        JSON.stringify({ threshold, language, notifyEnabled }),
        { scope: 'global' },
      );
      await ctx.fs.writeText(
        'guard-config.json',
        JSON.stringify({ mode: guardMode, threshold: guardThreshold, language, account }),
        { scope: 'global' },
      );
    } catch {
      /* non-fatal */
    }
  };
  await writeNotifyConfig();

  ctx.subscriptions.push(
    ctx.settings.onChange(async () => {
      await loadSettings();
      await writeNotifyConfig();
      rerenderAll();
      ctx.ui.registerPanel(makePanelDef());
    }),
  );
  ctx.subscriptions.push(
    ctx.env.onChange((env) => {
      lang = resolveLang(language, env && env.locale);
      rerenderAll();
      ctx.ui.registerPanel(makePanelDef());
    }),
  );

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

        const groupRow = (label, valueNode) => {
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
        };

        const render = async () => {
          if (disposed) return;
          let data;
          try {
            const res = await ctx.mcp.callTool(SERVER, 'get_quota', { sessionId: sid, account });
            data = JSON.parse(res.content[0].text);
          } catch (e) {
            card.setSummary(tr('额度不可用', 'Quota unavailable'), 'muted');
            elRoot.replaceChildren(el('div', 'kc-empty', tr('取数助手未就绪：', 'Data helper not ready: ') + (e.message || e)));
            return;
          }
          if (data.account) account = data.account;

          let pred = null;
          try {
            const pr = await ctx.mcp.callTool(SERVER, 'get_prediction', { account });
            pred = JSON.parse(pr.content[0].text);
          } catch {
            pred = null;
          }

          const windows = data.windows || [];
          const session = data.session || {};
          const tightest = windows.reduce((a, w) => (!a || w.remainingRatio < a.remainingRatio ? w : a), null);
          const tone = tightest ? toneFor(tightest.remainingRatio, threshold) : 'muted';
          const summary = tightest
            ? tr(`${tightest.label.zh} 剩 ${pct(tightest.remainingRatio)}`, `${tightest.label.en} ${pct(tightest.remainingRatio)} left`)
            : tr('无额度数据', 'No quota data');
          card.setSummary(summary, tone);

          const wrap = el('div');
          wrap.style.cssText = 'display:flex;flex-direction:column;gap:10px;';

          const accounts = data.accounts || [];
          if (accounts.length > 1) {
            const sel = el('select', 'kc-select');
            sel.style.cssText = 'width:100%;font-size:12px;';
            for (const a of accounts) {
              const opt = el('option', null, a.label[lang] || a.label.zh);
              opt.value = a.id;
              if (a.id === account) opt.selected = true;
              sel.appendChild(opt);
            }
            sel.addEventListener('change', async () => {
              account = sel.value;
              await ctx.storage.set('account', account);
              await writeNotifyConfig();
              await render();
            });
            wrap.appendChild(sel);
          }

          if (data.error) {
            const warn = el('div', null, errText(data.error));
            warn.style.cssText = 'font-size:12px;color:var(--color-warning);';
            wrap.appendChild(warn);
          }

          if (windows.length) {
            const g = el('div', 'kc-group');
            for (const w of windows) {
              const wt = toneFor(w.remainingRatio, threshold);
              const line = el('div', 'kc-group-row');
              line.style.cssText = 'display:flex;align-items:center;gap:10px;';
              const lab = el('span', null, w.label[lang] || w.label.zh);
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
            head.append(
              el('span', null, tr(`${tightest.label.zh}趋势`, `${tightest.label.en} trend`)),
              el('span', null, tr('剩余比例', 'Remaining')),
            );
            trendRow.append(head, sparkline(data.history, tightest.key, tone, tr('采样中…', 'Sampling…')));
            tg.appendChild(trendRow);

            const p = pred && (pred.predictions || []).find((x) => x.key === tightest.key);
            let etaText;
            if (!p || p.confidence === 'low') etaText = tr('采样中…', 'Sampling…');
            else if (p.resetExpired) etaText = tr('窗口即将重置', 'Window resetting soon');
            else if (p.trend === 'recovering') etaText = tr('额度回升中', 'Recovering');
            else if (p.resetsBeforeExhaust) etaText = tr('重置前不会耗尽', 'Won’t exhaust before reset');
            else if (p.etaHours == null) etaText = tr('消耗平稳', 'Stable');
            else if (p.etaHours >= 24) etaText = tr(`≈ ${(p.etaHours / 24).toFixed(1)} 天`, `≈ ${(p.etaHours / 24).toFixed(1)} days`);
            else etaText = tr(`≈ ${Math.round(p.etaHours)} 小时`, `≈ ${Math.round(p.etaHours)} hours`);
            const etaRow = el('div', 'kc-group-row');
            etaRow.style.cssText = 'display:flex;justify-content:space-between;font-size:12px;';
            etaRow.append(
              el('span', null, tr('预计可用', 'Est. time left')),
              el('span', null, etaText),
            );
            etaRow.lastChild.style.cssText = 'font-variant-numeric:tabular-nums;color:var(--color-text-muted);';
            tg.appendChild(etaRow);
            wrap.appendChild(tg);
          }

          const sg = el('div', 'kc-group');
          const tokVal = tr(
            `入 ${fmtTokens(session.input || 0)} · 出 ${fmtTokens(session.output || 0)} · 缓存 ${fmtTokens(session.cacheRead || 0)}`,
            `in ${fmtTokens(session.input || 0)} · out ${fmtTokens(session.output || 0)} · cache ${fmtTokens(session.cacheRead || 0)}`,
          );
          sg.appendChild(groupRow(tr('本会话', 'Session'), tokVal));

          const tpsWrap = el('span');
          tpsWrap.style.cssText = 'font-size:12px;font-variant-numeric:tabular-nums;';
          tpsNode = el('span', null, liveTps > 0 ? `≈ ${Math.round(liveTps)} tok/s` : tr('空闲', 'Idle'));
          tpsWrap.appendChild(tpsNode);
          sg.appendChild(groupRow(tr('输出速度', 'Output speed'), tpsWrap));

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
            sg.appendChild(groupRow(tr('模型', 'Model'), mv));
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
            cv.title = tr(
              '按官方公示价估算（输入20/缓存2/输出100 元/百万token），不同模型实际价格有差异。',
              'Estimated at published prices (input 20 / cache 2 / output 100 CNY per million tokens); actual prices vary by model.',
            );
            sg.appendChild(groupRow(tr('估算花费', 'Est. cost'), cv));
          }
          wrap.appendChild(sg);

          if (tightest && tightest.remainingRatio * 100 <= threshold) {
            const alert = el('div');
            alert.style.cssText = 'display:flex;align-items:center;gap:8px;font-size:12px;color:var(--color-warning);';
            alert.appendChild(el('span', 'kc-status kc-status--' + tone));
            alert.appendChild(
              el(
                'span',
                null,
                tr(
                  `${tightest.label.zh}额度偏低，建议收尾或切回常速模型。`,
                  `${tightest.label.en} quota low; consider wrapping up or switching to the standard model.`,
                ),
              ),
            );
            wrap.appendChild(alert);
          }

          elRoot.replaceChildren(wrap);
        };

        renders.add(render);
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
              if (tpsNode && liveTps > 0) tpsNode.textContent = `≈ ${Math.round(liveTps)} tok/s${tr('（上一轮）', ' (last turn)')}`;
            }
          });
        }

        return () => {
          disposed = true;
          renders.delete(render);
          clearInterval(timer);
          if (sub && sub.dispose) sub.dispose();
          elRoot.replaceChildren();
        };
      },
    }),
  );

  const makePanelDef = () => ({
    id: 'usage-report',
    title: tr('用量报表', 'Usage Report'),
    expandable: true,
      async mount(elRoot) {
        const money = (v) => Number(v || 0).toFixed(2);
        const render = async () => {
          try {
            const res = await ctx.mcp.callTool(SERVER, 'get_usage_report', { days: reportDays });
            const r = JSON.parse(res.content[0].text);
            const page = el('div', 'kc-page');
            page.style.cssText = 'display:flex;flex-direction:column;gap:14px;';

            const header = el('div', 'kc-header');
            header.style.cssText = 'display:flex;justify-content:space-between;align-items:center;';
            header.append(
              el('span', null, tr(`近 ${r.days} 天用量`, `Last ${r.days} days`)),
              el('span', null, tr(`合计 ${fmtTokens(r.totals.tokens)} · ≈ ¥${money(r.totals.cost)}`, `Total ${fmtTokens(r.totals.tokens)} · ≈ ¥${money(r.totals.cost)}`)),
            );
            header.lastChild.style.cssText = 'font-size:12px;color:var(--color-text-muted);font-variant-numeric:tabular-nums;';
            page.appendChild(header);

            const daily = r.daily || [];
            if (daily.length) {
              const max = Math.max(...daily.map((d) => d.tokens), 1);
              const W = 300, H = 90, bw = W / daily.length;
              const svg = document.createElementNS(SVG_NS, 'svg');
              svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
              svg.style.cssText = 'width:100%;height:90px;';
              daily.forEach((d, i) => {
                const h = Math.max(2, (d.tokens / max) * (H - 18));
                const rect = document.createElementNS(SVG_NS, 'rect');
                rect.setAttribute('x', i * bw + bw * 0.15);
                rect.setAttribute('y', H - 14 - h);
                rect.setAttribute('width', bw * 0.7);
                rect.setAttribute('height', h);
                rect.setAttribute('rx', '2');
                rect.setAttribute('fill', 'var(--color-accent)');
                svg.appendChild(rect);
                const t = document.createElementNS(SVG_NS, 'text');
                t.setAttribute('x', i * bw + bw / 2);
                t.setAttribute('y', H - 3);
                t.setAttribute('font-size', '7');
                t.setAttribute('text-anchor', 'middle');
                t.setAttribute('fill', 'var(--color-text-faint)');
                t.textContent = d.date.slice(5);
                svg.appendChild(t);
              });
              const g = el('div', 'kc-group');
              const row = el('div', 'kc-group-row');
              row.appendChild(svg);
              g.appendChild(row);
              page.appendChild(g);
            }

            const modelGroup = el('div', 'kc-group');
            for (const m of (r.byModel || []).slice(0, 6)) {
              const row = el('div', 'kc-group-row');
              row.style.cssText = 'display:flex;justify-content:space-between;font-size:12px;';
              row.append(el('span', null, m.model), el('span', null, `${fmtTokens(m.tokens)} · ¥${money(m.cost)}`));
              row.lastChild.style.cssText = 'color:var(--color-text-muted);font-variant-numeric:tabular-nums;';
              modelGroup.appendChild(row);
            }
            page.appendChild(modelGroup);

            const sessTitle = el('div', null, tr('Top 会话', 'Top sessions'));
            sessTitle.style.cssText = 'font-size:11px;color:var(--color-text-faint);';
            page.appendChild(sessTitle);
            const sessGroup = el('div', 'kc-group');
            for (const s of (r.bySession || []).slice(0, 5)) {
              const row = el('div', 'kc-group-row');
              row.style.cssText = 'display:flex;justify-content:space-between;font-size:12px;gap:8px;';
              const name = el('span', null, s.title || s.sessionId);
              name.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
              const val = el('span', null, `${fmtTokens(s.tokens)} · ¥${money(s.cost)}`);
              val.style.cssText = 'color:var(--color-text-muted);font-variant-numeric:tabular-nums;flex:none;';
              row.append(name, val);
              sessGroup.appendChild(row);
            }
            page.appendChild(sessGroup);

            elRoot.replaceChildren(page);
          } catch (e) {
            elRoot.replaceChildren(el('div', 'kc-empty', tr('报表不可用：', 'Report unavailable: ') + (e.message || e)));
          }
        };
        await render();
        const timer = setInterval(render, 60000);
        return () => {
          clearInterval(timer);
          elRoot.replaceChildren();
        };
      },
  });
  ctx.subscriptions.push(ctx.ui.registerPanel(makePanelDef()));
}
