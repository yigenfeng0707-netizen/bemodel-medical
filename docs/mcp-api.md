# MCP 接口文档

> BeModel 医疗本体平台的 MCP（Model Context Protocol）端点，暴露**只读**数据能力。
> 协议版本 `2025-03-26`，服务器 `bemodel-mcp/1.0.0`。

## 端点

```
POST /mcp
Content-Type: application/json
```

## 鉴权

| 情况 | 响应 |
|---|---|
| 未配置 `MCP_API_KEY` | HTTP 200，`{"code":500,"msg":"MCP 端点未配置 API Key（MCP_API_KEY），拒绝访问","data":null}` |
| Key 缺失或不匹配 | HTTP 200，`{"code":401,"msg":"MCP API Key 无效","data":null}` |
| 超限（60 次/分钟/IP） | HTTP 429，纯文本，非 JSON 信封 |

Key 可通过 `x-api-key` 头或 `Authorization: Bearer <key>` 传递。两种形式在限流**之后**校验，因此限流失效不会变成鉴权绕过。

## 方法

### `initialize`

握手。与 `tools/list` / `tools/call` 走同一个路由，所以**同样需要鉴权**（`mcpHandler.use` 的 API Key 校验是路由上第一个处理器，所有 POST 请求都经过它）。

**请求**

```json
{ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": { "name": "...", "version": "..." } } }
```

**响应**

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "protocolVersion": "2025-03-26",
    "capabilities": { "tools": {} },
    "serverInfo": { "name": "bemodel-mcp", "version": "1.0.0" }
  }
}
```

客户端随后应发 `notifications/initialized`（无响应）。

### `tools/list`

列出可用工具（需鉴权）。

**响应**

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "result": {
    "tools": [
      {
        "name": "ask_data_question",
        "description": "向 BeModel 语义层提问数据问题（智能问数）",
        "inputSchema": {
          "type": "object",
          "properties": { "question": { "type": "string", "description": "中文数据问题" } },
          "required": ["question"]
        }
      },
      {
        "name": "get_metric_card",
        "description": "获取指标口径卡并实测（探针）",
        "inputSchema": {
          "type": "object",
          "properties": { "metric": { "type": "string", "description": "指标名称或编码" } },
          "required": ["metric"]
        }
      }
    ]
  }
}
```

### `tools/call`

调用工具（需鉴权）。`params.name` 为工具名，`params.arguments` 为入参。

#### `ask_data_question`

向智能问数引擎提问。底层执行 Ontology2SQL：LLM 生成 SQL → 表/列白名单沙箱 → LIMIT 钳制 → 真执行 → LLM 组织答案。

**入参**

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `question` | string | 是 | 中文数据问题，如「2026 年 8 月取消未退费有多少笔」 |

**返回**

```json
{
  "jsonrpc": "2.0",
  "id": 3,
  "result": {
    "content": [
      { "type": "text", "text": "5 笔，合计 ¥205。\n\n【口径卡】取消未退费：HIS status=C 但无对应退费记录\n（追溯编号 trace-20261207-001）" }
    ]
  }
}
```

可能的回答形态：

- 有答案：`<数字> 笔，合计 ¥<金额>`，附口径卡与追溯编号。
- 歧义（A 型）：需要澄清的问题，会生成澄清任务。
- 词表缺口（V 型）：术语不在字典，回流到 `ontology/misses`。
- 不可回答：诚实返回「该问题当前无法回答」，不编造。

#### `get_metric_card`

获取指定指标的口径卡并**实时实测**探针 SQL。

**入参**

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `metric` | string | 是 | 指标名称或编码，如「取消未退费」 |

**返回**

```json
{
  "jsonrpc": "2.0",
  "id": 4,
  "result": {
    "content": [
      {
        "type": "text",
        "text": "【口径卡】取消未退费（fee_gap_cancel）\n口径：HIS 退费状态为 C 且无对应退费记录\n公式：SELECT COUNT(*) FROM ... WHERE status='C'\n探针 SQL：SELECT COUNT(*) FROM his_order WHERE status='C' AND refund_id IS NULL\n数据源：DS_HIS｜负责人：张三｜阈值：¥500\n最近实测：5 笔"
      }
    ]
  }
}
```

字段顺序：指标名（编码）→ 口径 → 公式 → 探针 SQL → 数据源 → 负责人 → 阈值 → 最近实测。探针失败时显示 `最近实测：探针失败（<错误摘要>）`。

## 错误

| 情形 | 返回 |
|---|---|
| 未知工具 | `{"jsonrpc":"2.0","id":...,"result":{"isError":true,"content":[{"type":"text","text":"未知工具 <name>"}]}}` |
| 未实现的方法 | HTTP 200，`{"jsonrpc":"2.0","id":...,"error":{"code":-32601,"message":"Method not found"}}` |
| 工具内部异常 | `{"jsonrpc":"2.0","id":...,"result":{"isError":true,"content":[{"type":"text","text":"<构造器名>"}]}}`，内容截断到 300 字符，不暴露堆栈 |

## 限流

`express-rate-limit`，窗口 60 秒、上限 60 次（`MCP_RATELIMIT_MAX` 可覆盖），输出标准 `RateLimit-*` 头，**不输出**旧版 `X-RateLimit-*` 头。

## 与 MCP 规范的差异

- 本端点为**只读**（`capabilities.tools` 为空，不声明 `prompts` / `resources`），也不支持 `sampling`。
- `tools/call` 的返回把结果包在 `content` 数组的单个 `text` 里，而非 MCP 标准的 `content` 多元素数组——这是为了与现有前端渲染管线对齐。
- 错误统一走 HTTP 200 + JSON-RPC 错误对象（与平台其他端点的信封风格一致），而非 HTTP 4xx/5xx。

## 启用

配置 `MCP_API_KEY`（强随机值，经空间 Secrets 注入）并重启容器。未配置时端点返回 500 拒绝，不暴露任何能力。
