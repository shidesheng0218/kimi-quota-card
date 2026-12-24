import { getQuota, getCachedQuota, clampNumber } from './quota-core.mjs';
import { aggregateUsage } from './usage.mjs';
import { predictExhaustion } from './predict.mjs';

const TOOLS = [
  {
    name: 'get_quota',
    description:
      '读取账号额度窗口（剩余比例与重置时间）、本会话已用 token 与模型，并记录/返回额度历史。支持多账号：accounts 列出全部凭据，account 指定账号。标签为中英双语对象。只读。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: '会话 ID；缺省取最近活跃会话。' },
        account: { type: 'string', description: '账号凭据文件名；缺省取第一个。' },
      },
    },
  },
  {
    name: 'get_usage_report',
    description:
      '用量报表：按天/按模型/按会话聚合最近 N 天的 token 与估算花费（来自本地 wire.jsonl）。只读。',
    inputSchema: {
      type: 'object',
      properties: { days: { type: 'number', description: '统计天数，默认 7。' } },
    },
  },
  {
    name: 'get_prediction',
    description:
      '耗尽预测：按历史燃烧速率推算各额度窗口预计何时用完，及是否会在重置前耗尽。样本不足返回低置信度。只读。',
    inputSchema: {
      type: 'object',
      properties: { account: { type: 'string', description: '账号凭据文件名；缺省取第一个。' } },
    },
  },
];

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

async function callTool(name, args) {
  if (name === 'get_quota') return getQuota(args);
  if (name === 'get_usage_report') return aggregateUsage({ days: clampNumber(args.days, 7, 1, 90) });
  if (name === 'get_prediction') {
    const q = await getCachedQuota({ account: args.account || null });
    return { ok: q.ok, account: q.account, predictions: predictExhaustion(q.windows || [], q.history || []), error: q.error || null };
  }
  throw new Error(`unknown tool ${name}`);
}

async function handle(req) {
  const { id, method, params } = req;
  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: (params && params.protocolVersion) || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'kimi-quota-card', version: '0.4.0' },
      },
    });
  } else if (method === 'notifications/initialized' || method === 'initialized') {
    /* notification */
  } else if (method === 'ping') {
    send({ jsonrpc: '2.0', id, result: {} });
  } else if (method === 'tools/list') {
    send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
  } else if (method === 'tools/call') {
    try {
      const data = await callTool(params && params.name, (params && params.arguments) || {});
      send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(data) }] } });
    } catch (e) {
      send({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: String(e.message || e) }) }], isError: true },
      });
    }
  } else if (id !== undefined) {
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `method not found ${method}` } });
  }
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    let req;
    try {
      req = JSON.parse(line);
    } catch {
      continue;
    }
    handle(req).catch((e) => {
      if (req && req.id !== undefined) send({ jsonrpc: '2.0', id: req.id, error: { code: -32603, message: String(e.message || e) } });
    });
  }
});
process.stdin.on('end', () => process.exit(0));
