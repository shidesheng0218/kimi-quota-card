import { getQuota } from './quota-core.mjs';

const TOOLS = [
  {
    name: 'get_quota',
    description:
      '读取账号额度窗口（剩余比例与重置时间）、本会话已用 token 与模型，并记录/返回额度历史用于趋势图。支持多账号：accounts 列出全部凭据，account 指定要查询的账号。标签为中英双语对象。只读。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: '会话 ID；缺省取最近活跃会话。' },
        account: { type: 'string', description: '账号凭据文件名；缺省取第一个。' },
      },
    },
  },
];

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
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
        serverInfo: { name: 'kimi-quota-card', version: '0.3.0' },
      },
    });
  } else if (method === 'notifications/initialized' || method === 'initialized') {
    /* notification */
  } else if (method === 'ping') {
    send({ jsonrpc: '2.0', id, result: {} });
  } else if (method === 'tools/list') {
    send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
  } else if (method === 'tools/call') {
    const name = params && params.name;
    if (name !== 'get_quota') {
      send({ jsonrpc: '2.0', id, error: { code: -32602, message: `unknown tool ${name}` } });
      return;
    }
    try {
      const data = await getQuota((params && params.arguments) || {});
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
