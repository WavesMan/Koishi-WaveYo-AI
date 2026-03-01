# koishi-plugin-waveyo-brain

[![npm](https://img.shields.io/npm/v/koishi-plugin-waveyo-brain?style=flat-square)](https://www.npmjs.com/package/koishi-plugin-waveyo-brain)

WaveYo 统一网关与推理编排中枢，负责 API 入口治理、模型路由、工具编排与上下文拼装

## 文档导航
- 总体方案：../WaveYo-AI-DEV%20Docs/WaveYo-Plugins-Plan.md
- 分步开发计划：../WaveYo-AI-DEV%20Docs/WaveYo-Dev-Plan.md
- Memory：../waveyo-memory/readme.md
- Learner：../waveyo-learner/readme.md
- Persona：../waveyo-persona/readme.md
- Guard：../waveyo-guard/readme.md
- Renderer：../waveyo-renderer/readme.md

## 总体说明
Brain 将外部请求收敛到统一 API 入口，完成鉴权、限流、版本治理与统一错误格式，再将内部能力按契约编排为“可复用服务”。同进程热路径走 Service 调用以降低延迟，跨进程与控制面请求走网关以获得安全与治理能力。

## 统一接口范式
- 版本：/api/v1，向后兼容优先，新增字段不破坏旧客户端
- 鉴权：Bearer JWT，按插件与能力范围配置 scopes
- 统一响应：成功返回 data、meta、traceId，失败返回 error.code、error.message、error.details、traceId
- 幂等：写入类接口支持 Idempotency-Key
- 分页：列表接口使用 limit 与 nextCursor
- 时间：毫秒时间戳，统一使用 UTC
- 速率限制：按用户与群维度限流，超限返回 429 与 retryAfter

## 本插件接口
- POST /api/v1/auth/token：发放服务与控制台令牌
  - 请求字段：clientId、clientSecret、scopes
  - 响应字段：token、expiresIn
- GET /api/v1/health：健康检查与版本信息
  - 响应字段：status、version、uptime
- GET /api/v1/brain/models：模型清单与路由权重
  - 响应字段：id、provider、tier、enabled、routingWeight
- PATCH /api/v1/brain/models/{id}：调整模型路由权重
  - 请求字段：enabled、routingWeight
  - 响应字段：id、enabled、routingWeight
- POST /api/v1/brain/infer：统一推理入口
  - 请求字段：persona、context、rag、tools、constraints
  - 响应字段：draft、usage、toolCalls、modelId、latencyMs
- POST /api/v1/brain/tools/execute：MCP 工具调用
  - 请求字段：toolName、args
  - 响应字段：result、citations、latencyMs

## 关键交互
- 与 Memory：读取分层记忆与时间轴上下文，写入消息索引
- 与 Persona：获取群级与关系因子人格拼装
- 与 Guard：审计草稿，返回风险等级与修订建议
- 与 Renderer：发送分切指令与节奏控制策略
- 与 Learner：异步画像与梗库更新的采样入口

## 数据与存储
- 模型路由与工具清单需要持久化配置，建议集中配置中心或数据库表管理
- 推理调用记录与审计日志建议按 traceId 归档，便于追踪与成本分析

## 架构图（ASCII）
适配器与客户端
  ↓
API 网关（鉴权、限流、版本、错误统一）
  ↓
Brain（路由、编排、工具）
  ↓
Persona → Guard → Renderer
  ↓
Memory（关系型、向量、时间轴）

## 潜在瓶颈与扩展
- 高峰期模型限流：按路由权重降级与结果缓存
- 工具调用成本：网关层缓存与熔断
- 审计阻塞：并行审计与前置过滤
